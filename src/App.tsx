import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Diagnostic, MatchInfo, OrderInput, PairSetting, SavedOrder, Team } from './domain/types';
import { createMatchInfo } from './domain/types';
import {
  createVersion,
  deriveOrderState,
  latestVersion,
  orderFingerprint,
} from './domain/orders/lifecycle';
import { seasonCommitStatus } from './domain/orders/seasonLedger';
import { orderOwnershipIssue, switchDiscardsWork, teamLabel } from './domain/orders/ownership';
import { validateHardConstraints } from './optimizer/constraints/validate';
import { formatStructureIssues } from './domain/games/format';
import { createId } from './utils/id';
import { UnsavedChanges } from './components/UnsavedChanges';
import { syncParticipants } from './domain/orders/participants';
import { guestsOf } from './domain/players/newPlayer';
import {
  autoValuesOf,
  syncMatchWithTeam,
  type AutoMatchValues,
} from './domain/orders/matchInfo';
import { createRunner, type OrderRunner } from './optimizer/runner';
import { useAppStore, type SaveOrderResult } from './state/appStore';
import {
  createUndoable,
  undoableReducer,
  type UndoableAction,
  type UndoableState,
} from './state/orderSession';
import { useArrangeHistory } from './features/arrange/useArrangeHistory';
import { BACK_TARGETS, PAGE_TITLES, TAB_FOR_PAGE, TABS, type Page } from './navigation';
import { onUpdateAvailable } from './pwa';
import { ConfirmDialog, EmptyState, STATE_META, StatusBadge, useOtherDialogOpen, useToast } from './components/ui';
import { Icon } from './components/icons';
import { Breadcrumbs, MenuButton, MenuDrawer, TeamSwitchButton } from './components/AppNav';
import { TeamManager } from './components/TeamManager';
import { ChangelogSheet, WhatsNewSheet } from './components/ChangelogSheet';
import { markWhatsNewSeen, pendingWhatsNew, readSeenVersion } from './components/whatsNew';
import { HomePage, type WorkingOrderSummary } from './pages/HomePage';
import { PlayersPage } from './pages/PlayersPage';
import { PairsPage } from './pages/PairsPage';
import { FormatsPage } from './pages/FormatsPage';
import { NewOrderSetup, SetupPage, activeIntel, hasNextOpponent, type SetupDraft } from './pages/SetupPage';
import { ResultPage } from './pages/ResultPage';
import { HistoryPage } from './pages/HistoryPage';
import { SettingsPage } from './pages/SettingsPage';
import { MorePage } from './pages/MorePage';
import { WelcomePage } from './pages/WelcomePage';
import { HarimaruLayer } from './features/harimaru/HarimaruLayer';
import { ViewerHome, ViewerOrder } from './pages/ViewerPages';
import { readWatchLink, replaceWatchLink, useWatchLink } from './features/matches/watchLink';

// Loaded only when the analytics screen is opened: it adds nothing to start-up and makes no
// network request until then.
const AnalyticsEntry = lazy(() => import('./features/analytics/ui/AnalyticsEntry'));
// MATCH RESULTS / LIVE MATCH: loaded only when opened, like analytics.
const MatchesEntry = lazy(() => import('./features/matches/ui/MatchesEntry'));
const ArrangePage = lazy(() => import('./features/arrange/ArrangePage'));

/**
 * Application shell.
 *
 * Owns navigation, the order session (with its undo history) and the optimizer runner.
 * The runner lives here rather than in a page so that generation survives navigating
 * between SETUP and RESULT.
 *
 * `record` is the persisted order the working copy belongs to. It is what makes a
 * re-generation from SETUP a *revision* of that order (UPDATED → v2) rather than a new
 * draft: it is only cleared when the captain explicitly starts a new order.
 */
export function App(): React.JSX.Element {
  // データ全体を置き換えたら (復元・全データ削除)、画面ごと作り直す。作業中のオーダー・開いていた履歴・
  // 当日の条件・進行中の生成は、置き換え前のデータのものなので、同じチーム ID でも引き継がない。
  return <AppShell key={useAppStore().dataset} />;
}

function AppShell(): React.JSX.Element {
  const store = useAppStore();
  const toast = useToast();
  // A link to a card or a game (new tab, reload) opens 観戦 straight away.
  const [page, setPage] = useState<Page>(() => (readWatchLink() ? 'watch' : 'home'));
  const leaveArrange = useArrangeHistory(page, setPage);
  // Once opened, アレンジ練習 stays loaded (hidden) so what was typed survives other screens.
  const [arrangeKept, setArrangeKept] = useState(false);
  if (page === 'arrange' && !arrangeKept) setArrangeKept(true);
  const arrangeView = arrangeKept ? (
    <Suspense key="arrange" fallback={page === 'arrange' ? <p className="small-text muted arrange-fallback">読み込み中…</p> : null}>
      <ArrangePage hidden={page !== 'arrange'} onLeave={leaveArrange} />
    </Suspense>
  ) : null;
  /**
   * Every shell (watching without a team, registering, the team's) is returned with アレンジ練習
   * beside it, in the same place: switching shells never reloads the practice. While it is shown
   * it covers the screen and the shell is hidden (`is-arrange`).
   */
  const withArrange = (shell: React.JSX.Element): React.JSX.Element => (
    <>
      {shell}
      {arrangeView}
      {store.outdated && !keepOutdated ? (
        <ConfirmDialog
          title="データが置き換えられました"
          message={`別のタブで、データ全体の置き換え (復元・全データ削除など) か、使用中のチームの削除が行われました。この画面で行う変更は、もう保存できません。読み込み直すと、この画面で作業中の内容 (未保存のオーダーなど)${store.unsaved.length > 0 ? `と、保存に失敗した変更 ${store.unsaved.length} 件` : ''}は破棄されます。`}
          confirmLabel="読み込み直す"
          onCancel={() => setKeepOutdated(true)}
          onConfirm={() => void store.reload().catch(() => toast.show('読み込めませんでした。ページを再読み込みしてください。', 'error'))}
        />
      ) : null}
      {confirmLeave ? (
        <ConfirmDialog
          title="アプリを更新する"
          message={`更新すると、この画面だけにある次の内容は失われます: ${losing.join('、')}。残す場合は、取りやめて保存してください。`}
          confirmLabel="破棄して更新"
          destructive
          onCancel={() => setConfirmLeave(null)}
          onConfirm={() => {
            setConfirmLeave(null);
            confirmLeave();
          }}
        />
      ) : null}
      {confirmSwitch ? (
        <ConfirmDialog
          title="チームを切り替える"
          message={
            confirmSwitch.typing
              ? `チーム登録で入力中の内容があります。${teamLabel(confirmSwitch.name)} に切り替えると破棄されます。`
              : `作業中のオーダーに保存されていない変更があります。${teamLabel(confirmSwitch.name)} に切り替えると破棄されます。残す場合は結果画面で保存または確定してください。`
          }
          confirmLabel="破棄して切り替える"
          destructive
          onCancel={() => {
            setConfirmSwitch(null);
            confirmSwitch.answer(false);
          }}
          onConfirm={() => {
            setConfirmSwitch(null);
            confirmSwitch.answer(true);
          }}
        />
      ) : null}
    </>
  );
  /** 置き換えの案内を閉じた (作業中の内容を見る・書き写すため)。保存は断られ続ける。 */
  const [keepOutdated, setKeepOutdated] = useState(false);
  const watchLink = useWatchLink();
  const [session, setSession] = useState<UndoableState | null>(null);
  const [diagnostics, setDiagnostics] = useState<Diagnostic[]>([]);
  /** The input of the attempt the diagnostics describe (it never replaces the order's own). */
  const [diagnosticInput, setDiagnosticInput] = useState<OrderInput | null>(null);
  const [generating, setGenerating] = useState(false);
  const runnerRef = useRef<OrderRunner | null>(null);
  /**
   * Generation token. Every request takes the next number; anything that makes a running
   * request unwanted (another team, a new order, opening a saved order, discarding, leaving
   * the app) bumps it. An answer whose number is no longer current — success, "no
   * solution" or failure alike — is dropped without touching the screen, the
   * notifications or the spinner, so it can never be shown or saved as this team's order.
   */
  const generationRef = useRef(0);

  /** Retires the running request (if any): its answer will be ignored. */
  const invalidateGeneration = useCallback(() => {
    generationRef.current += 1;
    setGenerating(false);
  }, []);

  const [draft, setDraft] = useState<SetupDraft | null>(null);
  const [match, setMatch] = useState<MatchInfo>(() => createMatchInfo());
  /** The persisted order record, once the captain has saved or finalized it. */
  const [record, setRecord] = useState<SavedOrder | null>(null);
  /** 作業中のオーダーの、保存できなかった最後の保存。やり直しは同じオーダーの保存にする (履歴に 2 件並べない)。 */
  const failedOrder = useRef<Pick<SavedOrder, 'id' | 'updatedAt'> | null>(null);
  const [applyUpdate, setApplyUpdate] = useState<(() => void) | null>(null);
  /** What to do once the captain agrees to discard unsaved work (null = no dialog). */
  const [confirmDiscard, setConfirmDiscard] = useState<(() => void) | null>(null);
  /** 切り替えると、作業中の未保存のオーダーか、チーム登録で入力中の内容 (`typing`) を失うチーム (null = 確認なし)。 */
  const [confirmSwitch, setConfirmSwitch] = useState<{ name: string; typing: boolean; answer: (discard: boolean) => void } | null>(null);
  /** 再読み込みで失う内容があるときに、確かめた後で行うこと (null = 確認なし)。 */
  const [confirmLeave, setConfirmLeave] = useState<(() => void) | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  /** チーム管理シート。ヘッダーと HOME のどちらの入口からも、この 1 つを開く。 */
  const [teamManagerOpen, setTeamManagerOpen] = useState(false);
  /** A format to open in the editor when FORMAT opens (the first-run "自分の構成を作る"). */
  const [formatToEdit, setFormatToEdit] = useState<string | null>(null);
  const [showChangelog, setShowChangelog] = useState(false);
  /** 起動中の版の「今回のアップデート」(未確認のときだけ。閉じたら空)。 */
  const [whatsNew, setWhatsNew] = useState(() => pendingWhatsNew(__APP_VERSION__, readSeenVersion()));
  const otherDialogOpen = useOtherDialogOpen();
  const closeWhatsNew = useCallback((thenHistory: boolean) => {
    markWhatsNewSeen(__APP_VERSION__);
    setWhatsNew([]);
    // 案内を閉じてから、既存の更新履歴を開く (モーダルを重ねない)。
    if (thenHistory) setShowChangelog(true);
  }, []);
  /**
   * Set while ORDER SETUP is open for a new order from HOME's one button: the page then holds
   * conditions of its own (the next match, or a match set by hand) and leaves the working copy
   * — session, record, draft, match header — untouched until 「オーダーを生成」. The number
   * re-creates the page each time the button is pressed. Leaving SETUP clears it.
   */
  const [newOrderSetup, setNewOrderSetup] = useState<number | null>(null);
  /**
   * Which match the working order was made for on the new-order SETUP (null: unknown — an
   * order opened otherwise). `other` (「別の試合を作る」, or a saved order of an n01 team with
   * no opponent data): its SETUP and RESULT never take the n01 next match's opponent data
   * from the team's latest analysis, on any re-generation. `next`: its SETUP keeps offering
   * only the players on the n01 roster, as when it was made.
   */
  const [origin, setOrigin] = useState<'next' | 'other' | null>(null);
  const handMade = origin === 'other' && !!store.activeTeam?.n01;
  const newOrderSerial = useRef(0);

  // A new build is never applied automatically — the captain decides when.
  useEffect(() => onUpdateAvailable((apply) => setApplyUpdate(() => apply)), []);

  useEffect(() => {
    runnerRef.current = createRunner();
    return () => {
      // Nothing that answers after the app is gone may write anything.
      generationRef.current += 1;
      runnerRef.current?.dispose();
      runnerRef.current = null;
    };
  }, []);

  const hasTeams = store.teams.length > 0;
  // Viewer without a team who chose 「チームを登録」.
  const [registering, setRegistering] = useState(false);
  /** 初期登録に入力中の内容がある (`WelcomePage`)。 */
  const [typingTeam, setTypingTeam] = useState(false);

  // The working order belongs to the team it was made for. Switching (or deleting) the
  // active team detaches it: otherwise SETUP re-syncs to the new team's roster while
  // `record` still points at the old team's order, and re-generating would write one
  // team's line-up into the other team's history.
  const workingTeam = useRef<string | null>(null);
  // 描画の前に切り離す: 切り替えは保存の応答で決まるので、新しいチームの画面に前のチームの作業を一瞬も出さない。
  useLayoutEffect(() => {
    if (!store.ready) return;
    const previous = workingTeam.current;
    workingTeam.current = store.activeTeamId;
    if (previous !== null && previous !== store.activeTeamId) {
      // A line-up still being computed for the old team must not arrive in this one.
      invalidateGeneration();
      setSession(null);
      setRecord(null);
      failedOrder.current = null;
      setOrigin(null);
      setDiagnostics([]);
      // One team's one-order helpers are nobody's in the other team.
      setDraft((current) => (current && current.guests.length > 0 ? clearGuests(current) : current));
    }
  }, [store.ready, store.activeTeamId, invalidateGeneration]);

  // Every screen opens at its top; keeping the previous screen's scroll offset made HOME
  // open mid-page with the main action scrolled out of view.
  useEffect(() => {
    window.scrollTo(0, 0);
    if (page !== 'formats') setFormatToEdit(null);
    if (page !== 'setup') setNewOrderSetup(null);
    // The address names a card only while 観戦 is shown.
    if (page !== 'watch' && page !== 'matches' && page !== 'live' && readWatchLink()) replaceWatchLink(null);
  }, [page]);

  // A link arriving while another screen is open (pasted into the address bar, back / forward).
  const linkKey = watchLink ? JSON.stringify(watchLink) : null;
  useEffect(() => {
    if (linkKey) setPage((current) => (current === 'watch' || current === 'matches' || current === 'live' ? current : 'watch'));
  }, [linkKey]);

  // "Delete everything" returns to the first-run state, so nothing from the old data may
  // linger in the working copy.
  useEffect(() => {
    if (!store.ready || hasTeams) return;
    invalidateGeneration();
    setSession(null);
    setRecord(null);
    setOrigin(null);
    setDiagnostics([]);
    setDraft(null);
    setPage('home');
  }, [store.ready, hasTeams, invalidateGeneration]);

  // Watching without a team opens on 観戦 (on choosing a league, and again after a reload).
  // Declared after the reset above, which sends a teamless app to ホーム, so this one wins.
  const viewing = store.ready && !hasTeams && (Boolean(store.settings.watch) || watchLink !== null);
  const wasViewing = useRef(false);
  useEffect(() => {
    if (viewing && !wasViewing.current) setPage('watch');
    wasViewing.current = viewing;
  }, [viewing]);

  // Keep the setup draft in step with the roster and the saved settings.
  useEffect(() => {
    if (!store.ready || !hasTeams) return;
    setDraft((current) => {
      const formatId =
        current && store.teamFormats.some((format) => format.id === current.formatId)
          ? current.formatId
          : (store.teamFormats[0]?.id ?? '');
      // The order's own guests are not on the roster: they are kept explicitly, or a roster
      // sync would drop their rows (and the conditions set on them).
      const guests = current?.guests ?? [];
      const participants = syncParticipants(current?.participants ?? [], store.teamPlayers, guests);
      return {
        formatId,
        participants,
        guests,
        preset: current?.preset ?? store.settings.lastPreset,
        settings: current?.settings ?? store.settings.optimizer,
      };
    });
  }, [store.ready, hasTeams, store.teamPlayers, store.teamFormats, store.settings]);

  /**
   * Keeps the match header in step with the active team (see `syncMatchWithTeam`).
   *
   * The previous automatic values are read into a local before the ref is updated: the
   * state updater runs after this effect body, so reading the ref from inside it would
   * always see the new values and never recognise an untouched field.
   */
  const autoMatch = useRef<AutoMatchValues>({ teamName: '', leagueName: '' });
  useEffect(() => {
    if (!store.ready) return;
    const previous = autoMatch.current;
    autoMatch.current = autoValuesOf(store.activeTeam);
    setMatch((current) => syncMatchWithTeam(current, previous, store.activeTeam));
  }, [store.ready, store.activeTeam]);

  /**
   * 使用中のチームを変える保存の結果を待っている間は、作業を増やさない: 成功すると切り離されるので、先に取った破棄の
   * 確認が古くなる。画面は `inert` にし、画面の外 (メニュー) や、始まっていた操作からのものはここで止める。
   */
  const switching = store.switching !== null;
  const dispatch = useCallback((action: UndoableAction) => {
    if (switching) return;
    setSession((current) => (current ? undoableReducer(current, action) : current));
  }, [switching]);

  const run = useCallback(
    async (requested: OrderInput, options?: { candidateCount?: number }, settledPairs?: (teamId: string) => Promise<PairSetting[]>) => {
      const runner = runnerRef.current;
      if (!runner || switching) return;
      // A game that contradicts itself (two player-count kinds, a two-player Singles) is
      // never generated: the format is corrected first (FORMAT screen).
      const structure = formatStructureIssues(requested.games);
      if (structure.length > 0) {
        toast.show(`生成できません: ${structure[0].message} フォーマット画面で修正してください。`, 'error');
        return;
      }
      generationRef.current += 1;
      const token = generationRef.current;
      // Still wanted: no newer request, no reset since, and still the active team's.
      const live = (): boolean => token === generationRef.current && requested.teamId === workingTeam.current;
      setGenerating(true);
      setDiagnostics([]);
      try {
        const input = settledPairs ? { ...requested, pairs: await settledPairs(requested.teamId) } : requested;
        if (!live()) return;
        const result = await runner.generate(input, options);
        if (!live()) return;
        if (result.ok) {
          setSession((current) => {
            const base = current && current.present.current ? current : createUndoable(input);
            // The input travels in the same action as its result, so a re-generation is a single
            // undo step: undo returns input and candidates together, never a mix of two runs.
            // An underdog plan travels with the result but is only offered, never shown first.
            // Its status travels with the same candidates; a result without one clears the last one.
            return undoableReducer(base, {
              type: 'generated',
              input,
              candidates: result.candidates,
              underdog: result.underdog ?? null,
              underdogStatus: result.underdogStatus ?? null,
            });
          });
          setDiagnostics([]);
          setPage('result');
        } else {
          setSession((current) => {
            // Keep the previous order visible so the captain does not lose their work;
            // the diagnostics explain why the new attempt failed. Its input stays too:
            // pairing the old line-up with the failed attempt's conditions would let a
            // later save store a combination that was never generated together.
            if (current?.present.current) return current;
            return undoableReducer(current ?? createUndoable(input), { type: 'setInput', input });
          });
          setDiagnostics(result.diagnostics);
          setDiagnosticInput(input);
          setPage('result');
          toast.show('条件を満たすオーダーがありません。理由を表示します。', 'error');
        }
      } catch (error) {
        if (!live()) return;
        toast.show(`生成に失敗しました: ${(error as Error).message}`, 'error');
      } finally {
        // A retired request leaves the spinner to the request that replaced it.
        if (token === generationRef.current) setGenerating(false);
      }
    },
    [toast, switching],
  );

  /**
   * Generation from SETUP.
   *
   * When the working copy belongs to a saved order (`record`), this is a revision of that
   * order: the record is kept, so the lifecycle compares the new line-up with the last
   * finalized version and shows UPDATED → "再確定 v2". A new order is started explicitly
   * (`startNewOrder`), never as a side effect of pressing generate.
   */
  const handleGenerate = useCallback(
    (input: OrderInput) => {
      // SETUP で変えられる項目だけ: 作りかけの条件が持つほかの値で、設定画面の変更を戻さない。
      const { fairnessScope, consecutiveMode, minAppearanceMode, defaultMaxConsecutive } = input.settings;
      store.updateSettings({
        lastPreset: input.preset,
        optimizer: { ...store.settings.optimizer, fairnessScope, consecutiveMode, minAppearanceMode, defaultMaxConsecutive },
      });
      // Never revise another team's order with this team's input.
      if (record && record.teamId !== input.teamId) setRecord(null);
      // 保存中のペア設定は、結果が決まってから使う: 保存できなかった「禁止の解除」で組ませない。
      void run(input, undefined, store.settledPairs);
    },
    [run, store, record],
  );

  /** Drops the working copy so the next generation is a brand-new order. */
  const resetWorkingOrder = useCallback(() => {
    invalidateGeneration();
    setSession(null);
    setRecord(null);
    failedOrder.current = null;
    setOrigin(null);
    setDiagnostics([]);
  }, [invalidateGeneration]);

  /**
   * True when the working copy holds anything not yet in storage: an order never saved,
   * or a saved order edited or re-generated since. `persist` stores the session's own
   * input and solution objects, so identity is exactly "unchanged since the last save".
   * The match header is compared by value on the fields the fingerprint reads: it is
   * rebuilt by the team-sync effect, so its identity says nothing. Every record in the
   * session has one (`persist` writes it; `openSavedOrder` fills it in for old records).
   */
  const unsaved =
    !!session?.present.current &&
    (!record ||
      record.solution !== session.present.current ||
      record.input !== session.present.input ||
      !sameMatch(record.match ?? match, match));

  /** 再読み込みすると失われる、この画面だけにある内容。 */
  const losing = [
    unsaved ? '保存していないオーダー' : null,
    generating ? '生成中のオーダー' : null,
    page === 'setup' ? 'オーダー設定で入力中の条件' : null,
    typingTeam ? 'チーム登録で入力中の内容' : null,
    store.saving ? '保存中の変更' : null,
    store.unsaved.length > 0 ? '保存に失敗した変更' : null,
    // 保存先のない環境では、再読み込みで何も残らない。
    store.backendKind === 'memory' && (hasTeams || store.settings.watch || store.settings.me) ? 'このタブにしかないすべてのデータ' : null,
  ].filter((entry) => entry !== null);
  /** 失う内容があれば確かめてから行う。 */
  const leaveWith = (action: () => void): void => {
    if (losing.length > 0) setConfirmLeave(() => action);
    else action();
  };
  // 新しい版のタブが待っている: 失うものがなければ譲る。あれば、保存するか破棄を選ぶまで接続を保つ。
  const mayRelease = store.connection === 'wanted' && losing.length === 0 && !otherDialogOpen;
  useEffect(() => {
    if (mayRelease) store.release();
  }, [mayRelease, store]);
  const updateNotice =
    store.connection === 'wanted' ? (
      <div className="notice warn" role="status">
        <Icon name="refresh" size={18} />
        <span className="grow small-text">
          {`別のタブで、新しいバージョンのアプリが待っています。${losing.length > 0 ? `この画面だけにある内容 (${losing.join('、')}) を保存すると切り替わります。` : '開いているダイアログを閉じると切り替わります。'}`}
        </span>
        <button type="button" className="btn small" onClick={() => leaveWith(store.release)}>
          切り替える
        </button>
      </div>
    ) : applyUpdate ? (
      <div className="notice info">
        <Icon name="refresh" size={18} />
        <span className="grow small-text">新しいバージョンがあります。</span>
        <button type="button" className="btn small primary" onClick={() => leaveWith(applyUpdate)}>
          更新
        </button>
      </div>
    ) : null;
  const workAtRisk = useRef({ from: store.activeTeamId, hasWork: false, typing: false });
  useLayoutEffect(() => {
    workAtRisk.current = { from: store.activeTeamId, hasWork: unsaved || generating || typingTeam, typing: typingTeam };
  });
  /**
   * 使用中のチームを `to` に変えてよいか: 失う作業 (生成中のものも、チーム登録で入力中の内容も) があれば確かめる。
   * 呼ばれた時点の作業を見るので、取得などで待った後に呼んでも、その間に始めた作業を見落とさない。答えたら、間を
   * 置かずに切り替えること。
   */
  const mayLeaveWork = useCallback((to: Pick<Team, 'id' | 'name'>): Promise<boolean> => {
    const { from, hasWork, typing } = workAtRisk.current;
    if (!switchDiscardsWork(from, to.id, hasWork)) return Promise.resolve(true);
    return new Promise((answer) =>
      setConfirmSwitch((asking) => {
        // 先の確認が開いたままなら、そちらは取りやめたものとする。
        asking?.answer(false);
        return { name: to.name, typing, answer };
      }),
    );
  }, []);
  /**
   * チームの切り替えは、どの入口からもここを通る。失う作業 (生成中のものも) があれば先に確かめ、保存できたときだけ
   * 切り替えて `then` を行う。失敗・拒否の理由はストアが知らせ、画面は元のチームのまま残る。
   */
  const requestSwitch = async (teamId: string, then?: () => void): Promise<void> => {
    const target = store.teams.find((team) => team.id === teamId);
    if (!target || store.switching || !(await mayLeaveWork(target))) return;
    const switched = await store.setActiveTeam(teamId);
    setTeamManagerOpen(false);
    if (!switched) return;
    toast.show(`${teamLabel(target.name)} に切り替えました`, 'ok');
    then?.();
  };
  const notices = (
    <>
      {updateNotice}
      <UnsavedChanges onSwitch={requestSwitch} />
      {store.switching ? (
        <div className="notice info team-switching" role="status" data-testid="team-switching">
          <span className="spinner" aria-hidden="true" />
          <span className="grow small-text">{store.switching}</span>
        </div>
      ) : null}
    </>
  );

  const startNewOrder = useCallback(
    (force = false) => {
      if (switching) return;
      const start = (): void => {
        resetWorkingOrder();
        // A guest plays one order: the next one starts without them.
        setDraft((current) => (current && current.guests.length > 0 ? clearGuests(current) : current));
        setPage('setup');
      };
      // Work that only exists in this session is never dropped without asking.
      if (!force && unsaved) {
        setConfirmDiscard(() => start);
        return;
      }
      start();
    },
    [unsaved, resetWorkingOrder, switching],
  );

  /**
   * Re-optimisation (spec §17). `keepGameId === null` keeps the current locks as they
   * are; otherwise every other game is pinned first so only the named game can change.
   */
  const handleReoptimise = useCallback(
    (keepGameId: string | null) => {
      if (!session?.present.current) return;
      const next =
        keepGameId === null ? session : undoableReducer(session, { type: 'lockAllExcept', gameId: keepGameId });
      setSession(next);
      void run(next.present.input, { candidateCount: 1 });
    },
    [run, session],
  );

  /**
   * HOME's one button (「次戦のオーダーを作る」 / 「オーダーを作る」): ORDER SETUP for a new order
   * opens at once, with the work in this session still as it was (see `newOrderSetup`).
   */
  const startOrderSetup = useCallback(() => {
    // A generation still running would answer into the page being left (RESULT would replace
    // SETUP). The order already on screen stays: only its pending re-generation is retired.
    invalidateGeneration();
    newOrderSerial.current += 1;
    setNewOrderSetup(newOrderSerial.current);
    setPage('setup');
  }, [invalidateGeneration]);

  /**
   * 「オーダーを生成」 on the new-order SETUP: a brand-new order with the conditions set there.
   * It replaces the working copy, so unsaved work is confirmed first; cancelling keeps that
   * work, and the new-order page, exactly as they were. The new order is never a revision of
   * the record that was open (`resetWorkingOrder` drops it before generating).
   */
  const generateNewOrder = useCallback(
    (input: OrderInput, nextMatch: MatchInfo, nextDraft: SetupDraft, madeFor: 'next' | 'other') => {
      const start = (): void => {
        resetWorkingOrder();
        setOrigin(madeFor);
        setMatch(nextMatch);
        setDraft(nextDraft);
        // From here SETUP edits this order like any other (back from RESULT, re-generation).
        setNewOrderSetup(null);
        handleGenerate(input);
      };
      if (unsaved) {
        setConfirmDiscard(() => start);
        return;
      }
      start();
    },
    [unsaved, resetWorkingOrder, handleGenerate],
  );

  const handleRegenerate = useCallback(() => {
    if (!session?.present.input) return;
    void run(session.present.input);
  }, [run, session]);

  /** SETUP's conditions for an order's input (its format, participants, guests, preset, settings). */
  const draftFor = useCallback(
    (input: OrderInput): SetupDraft => ({
      formatId: store.teamFormats.some((format) => format.id === input.formatId)
        ? input.formatId
        : (store.teamFormats[0]?.id ?? ''),
      // The order's own guests come back with it, from its snapshot of players.
      participants: syncParticipants(input.participants, store.teamPlayers, guestsOf(input.players)),
      guests: guestsOf(input.players),
      preset: input.preset,
      settings: input.settings,
    }),
    [store.teamFormats, store.teamPlayers],
  );

  const openSavedOrder = useCallback(
    (order: SavedOrder) => {
      // A generation still running belongs to whatever was open before.
      invalidateGeneration();
      const restored = undoableReducer(createUndoable(order.input), {
        type: 'generated',
        candidates: [order.solution],
      });
      setSession(restored);
      // A saved order carries the match it was played for, so re-sharing it later
      // reproduces the same header, and its versions so the lifecycle resumes correctly.
      // Orders saved before the match header existed have none: the header in use when
      // they are opened becomes their baseline, so later edits still count as unsaved.
      const baseline = order.match ?? match;
      setMatch(baseline);
      setRecord(order.match ? order : { ...order, match: baseline });
      failedOrder.current = null;
      // An order of an n01 team saved without opponent data (a match set by hand, or no data
      // then) never picks up today's next-match analysis when it is generated again.
      setOrigin(store.activeTeam?.n01 && !order.input.opponent ? 'other' : null);
      // SETUP edits this order from now on: restore the conditions it was generated
      // with, so going back and re-generating revises *this* order's line-up.
      setDraft(draftFor(order.input));
      setDiagnostics([]);
      setPage('result');
      toast.show('履歴から読み込みました', 'ok');
    },
    [toast, match, invalidateGeneration, draftFor, store.activeTeam],
  );

  /**
   * RESULT → SETUP from the underdog note (docs/UNDERDOG_PLAN.md §4.1): SETUP opens with the
   * conditions of the order on screen — format, participants and their conditions, guests,
   * preset — and the match header as it is. Nothing is generated and no preset is chosen here:
   * the captain picks 対戦相手最適化 and generates on SETUP as usual.
   */
  const openSetupFromResult = useCallback(() => {
    const input = session?.present.input;
    if (!input) return;
    setDraft(draftFor(input));
    setPage('setup');
  }, [session, draftFor]);

  const games = useMemo(() => {
    if (session?.present.input.games.length) return session.present.input.games;
    const format = store.teamFormats.find((entry) => entry.id === draft?.formatId);
    return format?.games ?? [];
  }, [session, store.teamFormats, draft]);

  const solution = session?.present.current ?? null;

  /**
   * Lifecycle state (追加要件 §2, §8).
   *
   * Derived from the finalized versions and a fingerprint of the working copy, so it can
   * never go stale: an edit that changes what the team would see flips FINALIZED to
   * UPDATED by itself, and merely opening the share screen cannot change it.
   */
  const currentFingerprint = useMemo(
    () => (solution ? orderFingerprint(games, solution.assignments, match) : null),
    [solution, games, match],
  );

  const lifecycle = useMemo(
    () => deriveOrderState(record?.versions ?? [], currentFingerprint),
    [record, currentFingerprint],
  );

  const seasonStatus = useMemo(() => {
    if (!record) return 'none' as const;
    const commit = store.seasonCommitFor(record.id);
    return seasonCommitStatus(commit, latestVersion(record.versions)?.version ?? null);
  }, [record, store]);

  // 別のタブ (または履歴の画面) で消えたオーダーには、もう保存できない。画面の内容は未保存の新しい
  // オーダーとして残す。
  useEffect(() => {
    setRecord((current) => (current && !store.orders.some((order) => order.id === current.id) ? null : current));
  }, [store.orders]);

  const savingOrder = useRef(false);
  // 「未保存の変更」の再試行で保存できたら、作業中のオーダーをその記録に結び付ける。別のタブの保存には結び付けない。
  useEffect(() => {
    const failed = failedOrder.current;
    const stored = failed && store.orders.find((order) => order.id === failed.id && order.updatedAt === failed.updatedAt);
    if (!stored) return;
    failedOrder.current = null;
    setRecord(stored);
  }, [store.orders]);

  /**
   * Creates or updates the persisted record for the current working order.
   *
   * The record's team is the team the order was generated for (`input.teamId`), and the
   * write is refused when that is not the active team or not the team of the record being
   * updated (`orderOwnershipIssue`): nothing is written rather than something repaired.
   */
  const persist = useCallback(
    async (mutate: (base: SavedOrder) => SavedOrder): Promise<SaveOrderResult | null> => {
      // 保存中にもう一度押しても、2 件目や次の版を作らない。
      if (!session?.present.current || savingOrder.current) return null;
      const issue = orderOwnershipIssue({ activeTeamId: store.activeTeamId, input: session.present.input, record });
      if (issue) return { status: 'refused', message: issue.message };
      const now = Date.now();
      const base: SavedOrder =
        record ??
        {
          id: failedOrder.current?.id ?? createId('ord'),
          teamId: session.present.input.teamId,
          title: `${new Date(now).toLocaleDateString('ja-JP')} ${session.present.current.meta.label}`,
          createdAt: now,
          updatedAt: now,
          input: session.present.input,
          solution: session.present.current,
          match,
          versions: [],
          seasonApplied: false,
        };

      const next = mutate({
        ...base,
        updatedAt: now,
        input: session.present.input,
        solution: session.present.current,
        match,
      });
      savingOrder.current = true;
      const generation = generationRef.current;
      try {
        const result = await store.saveOrder(next, record);
        // 保存を待つ間に別のオーダーに移っていたら、その画面には結び付けない。
        if (generation === generationRef.current && workingTeam.current === next.teamId) {
          failedOrder.current = result.status === 'failed' ? { id: next.id, updatedAt: next.updatedAt } : null;
          if (result.status === 'stored') setRecord(result.order);
          // 別のタブの版は上書きしない。画面の内容は、未保存の新しいオーダーとして残す。
          if (result.status === 'refused') setRecord(null);
        }
        return result;
      } finally {
        savingOrder.current = false;
      }
    },
    [record, session, store, match],
  );

  const handleSaveDraft = useCallback(async () => {
    const saved = await persist((base) => base);
    if (!saved) return;
    if (saved.status === 'stored') toast.show('履歴に保存しました', 'ok');
    else toast.show(saveProblem(saved), 'error');
  }, [persist, toast]);

  /**
   * Finalization (追加要件 §3, §4).
   *
   * Re-validates every hard constraint before freezing a version: a line-up that breaks
   * one must never be handed to the team as confirmed.
   */
  const handleFinalize = useCallback(async () => {
    if (!session?.present.current) return;
    const violations = validateHardConstraints(session.present.input, session.present.current.assignments);
    if (violations.length > 0) {
      toast.show(`確定できません: ${violations[0].message}`, 'error');
      return;
    }
    // An order made with a self-contradicting format stays viewable, but is not handed to
    // the team as confirmed.
    const structure = formatStructureIssues(session.present.input.games);
    if (structure.length > 0) {
      toast.show(`確定できません: ${structure[0].message} フォーマットを修正して作り直してください。`, 'error');
      return;
    }
    if (lifecycle === 'FINALIZED') {
      toast.show('すでに確定済みです (内容に変更はありません)', 'ok');
      return;
    }

    const saved = await persist((base) => ({
      ...base,
      versions: [
        ...base.versions,
        createVersion(session.present.input, session.present.current!, match, base.versions, Date.now()),
      ],
    }));
    if (!saved) return;
    if (saved.status !== 'stored') {
      toast.show(`確定できません: ${saveProblem(saved)}`, 'error');
      return;
    }
    const version = latestVersion(saved.order.versions)!;
    toast.show(`v${version.version} として確定しました`, 'ok');
  }, [session, lifecycle, persist, match, toast]);

  const handleCommitSeason = useCallback(async () => {
    if (!record) return;
    const version = latestVersion(record.versions);
    if (!version) return;
    // Season totals belong to the order's own team only.
    const issue = orderOwnershipIssue({ activeTeamId: store.activeTeamId, input: record.input, record });
    if (issue) {
      toast.show(`シーズン累計へ反映できません: ${issue.message}`, 'error');
      return;
    }
    const result = await store.commitSeason(record, version);
    toast.show(result.message, result.ok ? 'ok' : 'error');
    if (result.clamped.length > 0) {
      toast.show(`${result.clamped.length} 名の累計が 0 未満になるため 0 に丸めました`, 'error');
    }
  }, [record, store, toast]);

  const handleWithdrawSeason = useCallback(async () => {
    if (!record) return;
    const result = await store.withdrawSeason(record.id);
    toast.show(result.message, result.ok ? 'ok' : 'error');
  }, [record, store, toast]);

  const whatsNewSheet =
    whatsNew.length > 0 ? (
      <WhatsNewSheet version={__APP_VERSION__} entries={whatsNew} onClose={() => closeWhatsNew(false)} onShowHistory={() => closeWhatsNew(true)} />
    ) : null;

  if (store.connection === 'released' || store.connection === 'newer' || store.connection === 'failed') {
    return (
      <div className="app">
        <main className="app-main">
          <StorageStopped connection={store.connection} onRetry={store.retryOpen} onUpdate={applyUpdate} />
        </main>
      </div>
    );
  }

  if (!store.ready) {
    return (
      <div className="app">
        <main className="app-main">
          {store.connection === 'blocked' ? (
            <div className="notice warn" role="status">
              <Icon name="alert" size={18} />
              <span className="small-text">
                ほかのタブやウィンドウで、このアプリの以前のバージョンが開いています。作業中の内容を保存してから、すべて閉じてください。閉じると、保存済みのデータのまま自動で続きます。
              </span>
            </div>
          ) : null}
          <div className="loading">
            <span className="spinner" aria-hidden="true" />
            <p>読み込み中…</p>
          </div>
        </main>
      </div>
    );
  }

  // No team, but a league chosen to watch: the same five tabs as with a team, in the same places.
  // Watching, settings and the change log work as they are; ORDER and the team screens say a
  // team is needed and offer to register one (or the sample) right there.
  // 「自分として保存」だけの端末も (共有リンクから保存した場合など): ホームの「自分の成績」から開けるように。
  if (!hasTeams && (store.settings.watch || store.settings.me || watchLink) && !registering) {
    const register = (): void => setRegistering(true);
    const viewerPage: Page = page === 'result' ? 'setup' : page === 'players' || page === 'formats' || page === 'pairs' || page === 'history' ? 'more' : page;
    const watching = viewerPage === 'watch' || viewerPage === 'live' || viewerPage === 'matches';
    const viewerTitle = watching ? (store.settings.watch?.title ?? PAGE_TITLES.watch) : viewerPage === 'home' ? 'ホーム' : PAGE_TITLES[viewerPage];
    const viewerBack = viewerPage === 'settings' ? BACK_TARGETS[viewerPage] : undefined;
    return withArrange(
      <div className={['app viewer-shell', viewerPage === 'arrange' ? 'is-arrange' : ''].filter(Boolean).join(' ')}>
        <header className="app-header">
          {viewerBack ? (
            <button type="button" className="btn icon ghost header-back" onClick={() => setPage(viewerBack)} aria-label="戻る">
              <Icon name="chevronLeft" size={24} />
            </button>
          ) : (
            <span className="brand-mark" aria-hidden="true">
              <Icon name="target" size={20} />
            </span>
          )}
          <span className="header-titles">
            <span className="kicker">League Order</span>
            <h1>{viewerTitle}</h1>
          </span>
          <button type="button" className="btn small" onClick={register}>
            チームを登録
          </button>
        </header>
        <main className={['app-main', watching || viewerPage === 'analytics' || viewerPage === 'home' ? 'wide' : ''].filter(Boolean).join(' ')}>
          {notices}
          <div className="page-view" key={viewerPage}>
            {viewerPage === 'home' ? <ViewerHome onRegister={register} onNavigate={setPage} /> : null}
            {watching ? (
              <Suspense fallback={<p className="small-text muted">読み込み中…</p>}>
                <MatchesEntry key={viewerPage} page={viewerPage as 'watch' | 'live' | 'matches'} />
              </Suspense>
            ) : null}
            {viewerPage === 'analytics' ? (
              <Suspense fallback={<p className="small-text muted">読み込み中…</p>}>
                <AnalyticsEntry onNavigate={setPage} />
              </Suspense>
            ) : null}
            {viewerPage === 'setup' ? <ViewerOrder onRegister={register} onNavigate={setPage} /> : null}
            {viewerPage === 'more' ? <MorePage onNavigate={setPage} onShowChangelog={() => setShowChangelog(true)} onRegister={register} /> : null}
            {viewerPage === 'settings' ? <SettingsPage /> : null}
          </div>
        </main>
        <TabBar active={TAB_FOR_PAGE[viewerPage] ?? viewerPage} onSelect={setPage} />
        {showChangelog ? <ChangelogSheet onClose={() => setShowChangelog(false)} /> : null}
        {otherDialogOpen ? null : whatsNewSheet}
        {/* ハリマル (装飾。足場のある画面だけ・操作や読み上げには関与しない) */}
        <HarimaruLayer page={viewerPage} />
      </div>,
    );
  }

  if (!hasTeams) {
    return withArrange(
      <>
        {notices}
        <WelcomePage
          onTyping={setTypingTeam}
          mayLeaveWork={mayLeaveWork}
          onWatchBack={store.settings.watch || store.settings.me ? () => setRegistering(false) : undefined}
          onCreated={(next) => {
            if (next.kind === 'editFormat') {
              setFormatToEdit(next.formatId);
              setPage('formats');
            } else {
              setPage('home');
            }
          }}
        />
      </>,
    );
  }

  const latest = latestVersion(record?.versions ?? []);
  const working: WorkingOrderSummary | null = solution
    ? { lifecycle, version: latest?.version ?? 0, label: solution.meta.label, saved: !unsaved }
    : null;

  const hasActionBar =
    page === 'setup' || page === 'result' || page === 'players' || page === 'formats';
  const wide = page === 'home' || page === 'setup' || page === 'result' || page === 'analytics' || page === 'matches' || page === 'live' || page === 'watch';
  const teamless = page === 'matches' || page === 'live' || page === 'watch';
  const backTarget = BACK_TARGETS[page];
  const activeTab = TAB_FOR_PAGE[page] ?? page;
  const teamName = store.activeTeam?.name ?? 'チーム未設定';
  const title = page === 'home' ? (store.activeTeam?.name ?? PAGE_TITLES.home) : PAGE_TITLES[page];
  const stateMeta = STATE_META[lifecycle];

  return withArrange(
    <div className={['app', page === 'arrange' ? 'is-arrange' : ''].filter(Boolean).join(' ')}>
      <header className="app-header">
        {backTarget ? (
          <button
            type="button"
            className="btn icon ghost header-back"
            onClick={() => setPage(backTarget)}
            aria-label="戻る"
          >
            <Icon name="chevronLeft" size={24} />
          </button>
        ) : (
          <span className="brand-mark" aria-hidden="true">
            <Icon name="target" size={20} />
          </span>
        )}
        <span className="header-titles">
          <span className="kicker">
            League Order
            {page !== 'home' ? <span className="team"> / {teamName}</span> : null}
          </span>
          <h1>{title}</h1>
        </span>
        {page === 'result' && solution ? (
          <StatusBadge tone={stateMeta.tone} icon={stateMeta.icon}>
            {lifecycle === 'DRAFT' ? '下書き' : `v${latest?.version ?? 1}`}
          </StatusBadge>
        ) : null}
        {page === 'home' && store.activeTeam?.demo ? <span className="demo-badge">DEMO</span> : null}
        <TeamSwitchButton open={teamManagerOpen} onClick={() => setTeamManagerOpen(true)} />
        <MenuButton open={menuOpen} onClick={() => setMenuOpen(true)} />
      </header>

      <main
        className={['app-main', wide ? 'wide' : '', hasActionBar ? 'has-action-bar' : '']
          .filter(Boolean)
          .join(' ')}
      >
        <Breadcrumbs page={page} onNavigate={setPage} />
        {notices}
        {/* Keyed by the screen: its sections enter in a short stagger (CSS, `.page-view`).
            チームに属する画面は使用中のチームも鍵に含める: 切替の前後で画面が作り直され、
            元のチームの選手の絞り込みや選択が新しいチームに残らない (観戦の画面はチームに依存せず、切替を待つ間も使える)。 */}
        <div
          className="page-view"
          key={teamless ? page : `${page}:${store.activeTeamId}`}
          // 作り直さずに止める: 切り替えられなかったとき、入力中の内容もそのまま続けられる。
          inert={switching && !teamless}
        >
        {page === 'home' ? (
          <HomePage
            onNavigate={setPage}
            onStartOrder={startOrderSetup}
            working={working}
            onResume={() => setPage('result')}
            onOpenOrder={openSavedOrder}
            onOpenTeams={() => setTeamManagerOpen(true)}
          />
        ) : null}
        {page === 'players' ? <PlayersPage /> : null}
        {page === 'pairs' ? <PairsPage /> : null}
        {page === 'formats' ? <FormatsPage initialEditId={formatToEdit} /> : null}
        {page === 'setup' && newOrderSetup !== null ? (
          <NewOrderSetup
            key={newOrderSetup}
            baseDraft={draft}
            currentParticipants={draft?.participants ?? null}
            working={working}
            onResume={() => setPage('result')}
            onGenerate={generateNewOrder}
            generating={generating}
            onNavigate={setPage}
          />
        ) : null}
        {page === 'setup' && newOrderSetup === null && draft ? (
          <SetupPage
            draft={draft}
            onDraftChange={setDraft}
            match={match}
            onMatchChange={setMatch}
            onGenerate={handleGenerate}
            generating={generating}
            editing={
              record
                ? { title: record.title, latestVersion: latest?.version ?? null }
                : null
            }
            // Detaching drops the working copy, so it asks first exactly like a new order.
            onDetach={() => startNewOrder()}
            onNavigate={setPage}
            // A match set by hand keeps clear of the n01 next match on every re-generation.
            opponentIntel={handMade ? null : undefined}
            rosterOnly={origin === 'next'}
          />
        ) : null}
        {page === 'result' ? (
          session ? (
            <ResultPage
              session={session}
              dispatch={dispatch}
              games={games}
              diagnostics={diagnostics}
              diagnosticInput={diagnosticInput}
              generating={generating}
              match={match}
              onMatchChange={setMatch}
              onRegenerate={handleRegenerate}
              onReoptimise={handleReoptimise}
              record={record}
              lifecycle={lifecycle}
              seasonStatus={seasonStatus}
              onFinalize={handleFinalize}
              onSaveDraft={handleSaveDraft}
              onCommitSeason={handleCommitSeason}
              onWithdrawSeason={handleWithdrawSeason}
              onOpenSetup={openSetupFromResult}
              opponentPresetAvailable={!handMade && hasNextOpponent(activeIntel(store))}
            />
          ) : (
            <EmptyState
              title="まだオーダーがありません"
              action={
                <button type="button" className="btn primary" onClick={() => setPage('setup')}>
                  オーダーを作る
                </button>
              }
            >
              条件を設定して、最初のオーダーを生成してください。
            </EmptyState>
          )
        ) : null}
        {page === 'history' ? (
          <HistoryPage onOpen={openSavedOrder} onNewOrder={() => startNewOrder()} />
        ) : null}
        {page === 'settings' ? <SettingsPage /> : null}
        {page === 'more' ? <MorePage onNavigate={setPage} onShowChangelog={() => setShowChangelog(true)} /> : null}
        {page === 'analytics' ? (
          <Suspense fallback={<p className="small-text muted">読み込み中…</p>}>
            <AnalyticsEntry onNavigate={setPage} />
          </Suspense>
        ) : null}
        {teamless ? (
          <Suspense fallback={<p className="small-text muted">読み込み中…</p>}>
            <MatchesEntry
              key={page}
              page={page as 'watch' | 'live' | 'matches'}
              onOrder={(teamId) => (teamId === store.activeTeamId ? setPage('setup') : requestSwitch(teamId, () => setPage('setup')))}
            />
          </Suspense>
        ) : null}
        </div>
      </main>

      <TabBar
        active={activeTab}
        // Once an order has been generated, the ORDER tab returns to the result rather than the
        // setup form: that is the screen the captain is working on, and the header's back arrow
        // still leads to the setup.
        onSelect={(next) => setPage(next === 'setup' && session?.present.current ? 'result' : next)}
      />

      {/* ハリマル (装飾。足場のある画面だけ・操作や読み上げには関与しない) */}
      <HarimaruLayer page={page} />

      {menuOpen ? (
        <MenuDrawer
          page={page}
          teamName={teamName}
          leagueName={store.activeTeam?.leagueName}
          showAnalytics
          working={solution ? { lifecycle, version: latest?.version ?? 0 } : null}
          onNavigate={setPage}
          onNewOrder={() => startNewOrder()}
          onShowChangelog={() => setShowChangelog(true)}
          onClose={() => setMenuOpen(false)}
        />
      ) : null}

      {showChangelog ? <ChangelogSheet onClose={() => setShowChangelog(false)} /> : null}

      {teamManagerOpen ? <TeamManager onSwitch={requestSwitch} mayLeaveWork={mayLeaveWork} onClose={() => setTeamManagerOpen(false)} /> : null}

      {/* ほかのダイアログ (どの画面のシートも) が開いている間は出さず、閉じてから案内する。 */}
      {otherDialogOpen ? null : whatsNewSheet}

      {confirmDiscard ? (
        <ConfirmDialog
          title="新しいオーダーを作る"
          message="作業中のオーダーに保存されていない変更があります。破棄して新しいオーダーを作りますか？ 残す場合は結果画面で保存または確定してください。"
          confirmLabel="破棄して作成"
          destructive
          onCancel={() => setConfirmDiscard(null)}
          onConfirm={() => {
            const action = confirmDiscard;
            setConfirmDiscard(null);
            action();
          }}
        />
      ) : null}
    </div>,
  );
}

/** 保存先を使えない画面。データは残っているので、空の状態では始めない。 */
function StorageStopped({ connection, onRetry, onUpdate }: { connection: 'released' | 'newer' | 'failed'; onRetry: () => void; onUpdate: (() => void) | null }): React.JSX.Element {
  const reload = (): void => window.location.reload();
  return (
    <div className="notice warn" role="alert">
      <Icon name="alert" size={18} />
      <span className="grow small-text">
        {connection === 'released'
          ? '別のタブで新しいバージョンのアプリが開かれたため、この画面では保存できなくなりました。再読み込みすると、保存済みのデータで続けられます。'
          : connection === 'newer'
            ? 'この端末のデータは、新しいバージョンのアプリで保存されています。アプリを更新してください (データは変更していません)。'
            : '保存データを開けませんでした。データは変更していません。ほかのタブを閉じてから再試行してください。'}
      </span>
      {connection === 'failed' ? (
        <button type="button" className="btn small primary" onClick={onRetry}>
          再試行
        </button>
      ) : null}
      {connection === 'newer' && onUpdate ? (
        <button type="button" className="btn small primary" onClick={onUpdate}>
          更新
        </button>
      ) : (
        <button type="button" className="btn small" onClick={reload}>
          再読み込み
        </button>
      )}
    </div>
  );
}

/** 保存できなかった理由と、画面に残っている内容の扱い。 */
function saveProblem(result: Exclude<SaveOrderResult, { status: 'stored' }>): string {
  return result.status === 'refused'
    ? `${result.message} 画面の内容は残っています。もう一度保存すると、新しいオーダーとして保存します。`
    : result.message;
}

/** Same header as far as a shared order is concerned (the fields `orderFingerprint` reads). */
function sameMatch(a: MatchInfo, b: MatchInfo): boolean {
  return (
    a.leagueName.trim() === b.leagueName.trim() &&
    a.teamName.trim() === b.teamName.trim() &&
    a.opponentName.trim() === b.opponentName.trim() &&
    a.matchDate.trim() === b.matchDate.trim()
  );
}

/** The draft without its one-order helpers (and their participant rows). */
function clearGuests(draft: SetupDraft): SetupDraft {
  const gone = new Set(draft.guests.map((guest) => guest.id));
  return { ...draft, guests: [], participants: draft.participants.filter((config) => !gone.has(config.playerId)) };
}

/** The bottom bar: the same five tabs with or without a team. */
function TabBar({ active, onSelect }: { active: Page; onSelect: (page: Page) => void }): React.JSX.Element {
  return (
    <nav className="tab-bar" aria-label="メインナビゲーション">
      {TABS.map((tab) => (
        <button type="button" key={tab.page} onClick={() => onSelect(tab.page)} aria-current={active === tab.page ? 'page' : undefined}>
          <span className="tab-icon" aria-hidden="true">
            <Icon name={tab.icon} size={21} />
          </span>
          <span className="tab-label">{tab.label}</span>
        </button>
      ))}
    </nav>
  );
}
