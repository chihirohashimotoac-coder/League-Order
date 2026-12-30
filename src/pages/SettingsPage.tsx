import { useMemo, useRef, useState } from 'react';
import type { AppSettings, ScoreWeights } from '../domain/types';
import { DEFAULT_N01_SETTINGS } from '../domain/types';
import { HISTORY_DEPTH_MAX } from '../domain/n01/recency';
import { DEFAULT_OPTIMIZER_SETTINGS, DEFAULT_WEIGHTS } from '../domain/orders/presets';
import { parseBackup, serialiseBackup } from '../storage/backup';
import { downloadText } from '../share';
import { useAppStore } from '../state/appStore';
import { adoptDeviceTicket } from '../storage/deviceTicket';
import { RESET_TARGETS, clearDeviceData, resetDeviceState } from '../state/deviceReset';
import { ledgerProblems, totalsBelowLedger } from '../storage/integrity';
import { StorageRefusal } from '../storage/db';
import { DEFAULT_SETTINGS } from '../storage/repository';
import { Accordion, Card, ConfirmDialog, RadioCards, Stepper, useToast } from '../components/ui';
import { BarChart } from '../components/motion';
import { ChangelogSheet } from '../components/ChangelogSheet';
import { THEMES, useTheme, type ThemeId } from '../components/theme';
import { saveHarimaruEnabled, useHarimaruEnabled } from '../features/harimaru/preference';
import { saveArrangeReviewEnabled, useArrangeReviewEnabled } from '../features/arrange/preference';

// The opponent term is not a custom weight: it only means something with opponent data,
// which the opponent-optimised preset brings along.
const WEIGHT_LABELS: { key: Exclude<keyof ScoreWeights, 'opponentWin'>; label: string; hint: string }[] = [
  { key: 'strength', label: '戦力 (Rating / PPR)', hint: '高いほど Rating・PPR の高い選手を優先' },
  { key: 'gameFit', label: 'ゲーム適性', hint: '高いほど得意なゲームに配置' },
  { key: 'pairFit', label: 'ペア相性', hint: '高いほど相性の良いペアを優先' },
  { key: 'fairness', label: '出場回数の公平性', hint: '高いほど出場回数を均等化' },
  {
    key: 'roleFairness',
    label: '役割の分散 (Singles 等)',
    hint: '高いほど Singles・Doubles などを同じ選手に集中させない',
  },
  { key: 'novelty', label: '新ペア度', hint: '高いほど未経験のペアを優先' },
  { key: 'consecutive', label: '連続出場ペナルティ', hint: '高いほど連続出場を避ける' },
  { key: 'season', label: 'シーズン不均衡ペナルティ', hint: '高いほどシーズン累計を均等化' },
];

/** Upper end of each custom-weight slider (unchanged range; also the chart's full scale). */
const WEIGHT_MAX = 2;

/** SETTINGS screen: custom weights, engine budget, JSON import/export (spec §23, §26). */
export function SettingsPage(): React.JSX.Element {
  const store = useAppStore();
  const toast = useToast();
  const fileInput = useRef<HTMLInputElement>(null);
  const [pendingImport, setPendingImport] = useState<{
    snapshot: BackupSnapshot;
    warnings: string[];
    /** 確認に示している、この端末の (保存先の) 今の内容。 */
    seen: BackupSnapshot;
    /** 置き換えなかった理由 (示した後に別のタブで変わったなど)。 */
    refused?: string;
  } | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetFailure, setResetFailure] = useState<string | null>(null);
  const working = useRef(false);
  const [showChangelog, setShowChangelog] = useState(false);
  const [importErrors, setImportErrors] = useState<string[]>([]);

  const settings = store.settings;
  const [theme, setTheme] = useTheme();
  const harimaru = useHarimaruEnabled();
  const arrangeReview = useArrangeReviewEnabled();
  const n01 = settings.n01 ?? DEFAULT_N01_SETTINGS;

  const update = (change: Partial<AppSettings>): void => void store.updateSettings(change);

  const current = store.snapshot();
  const { players, orders, seasonCommits, teams } = current;
  const seasonIssues = useMemo(() => {
    const data = { players, orders, seasonCommits, teams };
    return [...ledgerProblems(data), ...totalsBelowLedger(data)];
  }, [players, orders, seasonCommits, teams]);

  /** 置き換え・全削除で一緒に失われるもの。 */
  const unsavedLoss = store.unsaved.length > 0 ? <p className="notice warn small-text">{`保存に失敗した変更 ${store.unsaved.length} 件も破棄します。`}</p> : null;

  const handleFile = async (file: File): Promise<void> => {
    setImportErrors([]);
    let raw: string;
    try {
      raw = await file.text();
    } catch (error) {
      setImportErrors([`ファイルを読み取れませんでした (${(error as Error).message || '原因不明'})。保存先のアプリやクラウドから、この端末にダウンロードし直してください。`]);
      return;
    }
    const result = parseBackup(raw);
    if (!result.ok) {
      setImportErrors(result.errors);
      return;
    }
    try {
      setPendingImport({ snapshot: result.snapshot, warnings: result.warnings, seen: await store.storedSnapshot() });
    } catch (error) {
      setImportErrors([error instanceof StorageRefusal ? error.message : 'この端末のデータを読み取れないため、置き換える前の確認ができません。もう一度お試しください。']);
    }
  };

  const restore = async (pending: NonNullable<typeof pendingImport>): Promise<void> => {
    if (working.current) return;
    working.current = true;
    try {
      await store.replaceEverything(pending.snapshot, { seen: pending.seen });
      toast.show('インポートしました', 'ok');
      setPendingImport(null);
    } catch (error) {
      // 失敗はストアが通知済み: ダイアログを開いたまま、今の内容を示し直して、もう一度試せる。
      const seen = await store.storedSnapshot().catch(() => pending.seen);
      const refused = error instanceof StorageRefusal ? error.message : '保存に失敗したため、置き換えていません。もう一度お試しください。';
      setPendingImport((shown) => (shown === pending ? { ...pending, seen, refused } : shown));
    } finally {
      working.current = false;
    }
  };

  const exportJson = async (): Promise<void> => {
    // 端末の日付 (sv-SE は YYYY-MM-DD で書く)。toISOString は UTC なので、日本時間 9 時前は前日になる。
    const stamp = new Date().toLocaleDateString('sv-SE');
    let exported: Awaited<ReturnType<typeof store.exportSnapshot>>;
    try {
      exported = await store.exportSnapshot();
    } catch {
      toast.show('保存先を読み取れないため、書き出していません。もう一度お試しください。', 'error');
      return;
    }
    downloadText(serialiseBackup(exported.snapshot), `darts-order-backup-${stamp}.json`);
    const notes = [
      exported.replaced ? '別のタブで置き換えられた後のデータです。' : '',
      store.unsaved.length > 0 ? `未保存の変更 ${store.unsaved.length} 件は含まれていません。` : '',
    ].join('');
    toast.show(`JSON をエクスポートしました${notes ? `。${notes}` : ''}`, notes ? undefined : 'ok');
  };

  const eraseEverything = async (): Promise<void> => {
    if (working.current) return;
    working.current = true;
    setResetFailure(null);
    let cleared = false;
    try {
      // 運営データを消せない環境・古い画面なら、端末の設定にも手を付けない。
      await store.checkReplaceable();
      const failed = await clearDeviceData(store.backendKind);
      cleared = true;
      // 本体の保存先が IndexedDB なら、キャッシュも消せるはずなので、消せるまで本体には進まない。
      if (failed.length > 0 && store.backendKind === 'indexeddb') {
        setResetFailure(`${failed.join('・')}を削除できませんでした。別のタブで開いていれば閉じてください。チームなどの運営データは、まだ削除していません。もう一度お試しください。`);
        return;
      }
      await store.replaceEverything({ teams: [], players: [], formats: [], pairs: [], orders: [], seasonCommits: [], settings: DEFAULT_SETTINGS }, { onStored: resetDeviceState });
      if (failed.length > 0) toast.show(`チームなどの運営データは削除しました。${failed.join('・')}は、ブラウザが保存先を開かせないため、削除を確認できませんでした。残さず消すには、ブラウザの設定でこのサイトのデータを削除してください。`, 'error');
      else toast.show('すべてのデータを削除しました', 'ok');
    } catch {
      // 理由はストアが通知済み。
      setResetFailure(
        cleared
          ? 'この端末の表示設定とキャッシュは削除しましたが、チームなどの運営データは削除できませんでした。もう一度お試しください。'
          : 'この環境または画面では、すべてのデータを削除できません。何も削除していません。',
      );
    } finally {
      // 失敗して使い続けるときも、これから取得する分はキャッシュできるようにする (前からの処理の書き込みは断ったまま)。
      if (cleared) adoptDeviceTicket();
      working.current = false;
    }
  };

  return (
    <>
      <Card title="バックアップと移行" className="backup-card">
        <div className="backup-grid">
          <div className="backup-actions">
            <section aria-labelledby="backup-export-title">
              <h3 className="section-mini" id="backup-export-title">書き出し (JSON)</h3>
              <p className="small-text">この端末にある<strong>全チーム分</strong>のデータを 1 つの JSON ファイルに保存します。後任の方や別の端末へは、このファイルを渡してください。</p>
              <button
                type="button"
                className="btn small"
                onClick={() => void exportJson()}
              >
                JSON エクスポート
              </button>
            </section>
            <section aria-labelledby="backup-import-title">
              <h3 className="section-mini" id="backup-import-title">復元 (JSON)</h3>
              <p className="small-text">
                ファイルの内容で<strong>この端末のデータをすべて置き換えます</strong> (追加ではありません)。ファイルを選ぶと、置き換える前に件数を確認でき、キャンセルできます。
              </p>
              <button type="button" className="btn small" onClick={() => fileInput.current?.click()}>
                JSON インポート
              </button>
              {importErrors.length > 0 ? (
                <NoticeList tone="danger" title="インポートしていません (この端末のデータは変わっていません)" items={importErrors} />
              ) : null}
            </section>
          </div>
          <BackupContents title="この端末のデータ (書き出しの対象)" snapshot={current} />
        </div>
        {seasonIssues.length > 0 ? (
          <NoticeList tone="warn" title="シーズン累計を確認してください" items={seasonIssues}>
            自動では直しません。以前の JSON バックアップと見比べ、必要ならメンバーの編集で累計を直してください。
          </NoticeList>
        ) : null}
        <p className="small-text muted" style={{ marginBottom: 0 }}>
          保存先: {store.backendKind === 'indexeddb' ? 'IndexedDB (このブラウザ内)' : store.backendKind === 'localstorage' ? 'localStorage (このブラウザ内)' : 'メモリ (非永続・タブを閉じると消えます)'}
        </p>
        <input
          ref={fileInput}
          type="file"
          accept="application/json,.json"
          className="visually-hidden"
          // Opened by the 「JSON インポート」 button above; out of the Tab order, but named.
          aria-label="インポートする JSON ファイル"
          tabIndex={-1}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void handleFile(file);
          }}
        />
      </Card>

      {/* One open at a time: the long settings stay out of the way until needed. */}
      <Accordion
        group="settings"
        icon="image"
        title="表示テーマ"
        note={`${THEMES.find((entry) => entry.key === theme)?.label ?? ''} ・ この端末だけに保存`}
      >
        <RadioCards
          label="画面の配色"
          value={theme}
          options={THEMES.map(({ key, label, hint }) => ({ key, label, hint }))}
          onChange={(next: ThemeId) => {
            if (!setTheme(next)) toast.show('この端末に保存できませんでした。再読み込みすると元のテーマに戻ります。', 'error');
          }}
          hint="見た目だけの設定です。オーダー・データ・共有画像には影響せず、バックアップにも含まれません。"
        />
      </Accordion>

      <Accordion
        group="settings"
        icon="spark"
        title="ハリマル"
        note={`${harimaru ? '表示する' : '表示しない'} ・ この端末だけに保存`}
      >
        <label className="check-row">
          <input
            type="checkbox"
            checked={harimaru}
            onChange={(event) => {
              if (!saveHarimaruEnabled(event.target.checked)) {
                toast.show('この端末に保存できませんでした。再読み込みすると元の設定に戻ります。', 'error');
              }
            }}
            data-testid="harimaru-toggle"
          />
          <span className="small-text">ハリマルを表示する</span>
        </label>
        <p className="tiny muted" style={{ marginBottom: 0 }}>
          ホーム画面のカードの余白を、小さなキャラクターが歩いたり眠ったりします。見た目だけの設定で、オーダー・データ・共有画像には影響せず、バックアップにも含まれません。端末の「視差効果を減らす／動きを減らす」設定がオンのときは表示しません。
        </p>
      </Accordion>

      <Accordion
        group="settings"
        icon="target"
        title="アレンジ評価"
        note={`${arrangeReview ? '表示する' : '表示しない'} ・ この端末だけに保存`}
      >
        <label className="check-row">
          <input
            type="checkbox"
            checked={arrangeReview}
            onChange={(event) => {
              if (!saveArrangeReviewEnabled(event.target.checked)) {
                toast.show('この端末に保存できませんでした。再読み込みすると元の設定に戻ります。', 'error');
              }
            }}
            data-testid="arrange-review-toggle"
          />
          <span className="small-text">試合の Leg 履歴にアレンジ評価を表示する</span>
        </label>
        <p className="tiny muted" style={{ marginBottom: 0 }}>
          終了した 01 の Leg で、各ラウンドの残し方と結果を 01 Arrangement Support が評価します (開いたときだけ)。n01 の 01 ゲームはセパレートブル・ダブルアウトとして評価します (League Order の標準。ATDO・TDO・TDA はオーナー確認済み)。ソフトダーツの大会は自動では評価しません。ルールが違う試合だけ、評価欄でその試合のルールを指定できます (この端末だけに保存)。記録に狙いは無いため、判断の良し悪しは評価しません。オーダー・データには影響せず、バックアップにも含まれません。
        </p>
      </Accordion>

      <Accordion
        group="settings"
        icon="refresh"
        title="n01 連携"
        note={`自動同期 ${n01.autoSync ? 'オン' : 'オフ'} ・ 推定勝率 ${n01.showPredictions ? '表示' : '非表示'} ・ 過去 ${n01.historyDepth} シーズン`}
      >
        <label className="check-row">
          <input
            type="checkbox"
            checked={n01.autoSync}
            onChange={(event) => update({ n01: { ...n01, autoSync: event.target.checked } })}
          />
          <span className="small-text">「次戦のオーダーを作る」の前に n01 と同期する</span>
        </label>
        <label className="check-row">
          <input
            type="checkbox"
            checked={n01.showPredictions}
            onChange={(event) => update({ n01: { ...n01, showPredictions: event.target.checked } })}
          />
          <span className="small-text">推定勝率を表示する (共有画像には表示されません)</span>
        </label>
        <div className="row between" style={{ marginTop: 8 }}>
          <span className="small-text">過去シーズンの取得数 (相手分析)</span>
          <Stepper
            label="過去シーズンの取得数"
            value={n01.historyDepth}
            min={0}
            max={HISTORY_DEPTH_MAX}
            onChange={(next) => update({ n01: { ...n01, historyDepth: next } })}
          />
        </div>
        <p className="tiny muted" style={{ marginBottom: 0 }}>
          多いほど相手の傾向を広く見ますが、同期に時間がかかります (既定 {DEFAULT_N01_SETTINGS.historyDepth})。
        </p>
      </Accordion>

      <Accordion
        group="settings"
        icon="sliders"
        title="カスタムウェイト"
        note="プリセット「カスタム」で使う評価の重み"
      >
        <p className="tiny muted" style={{ marginTop: 0 }}>
          プリセット「カスタム」を選んだときに使用します。0 にするとその項目を無視します。
        </p>
        <div className="weight-chart">
          <span className="kicker">BALANCE</span>
          <BarChart
            label="ウェイトの配分"
            data={WEIGHT_LABELS.map(({ key, label }) => ({
              key,
              label,
              ratio: settings.customWeights[key] / WEIGHT_MAX,
              display: settings.customWeights[key].toFixed(2),
              muted: settings.customWeights[key] === 0,
            }))}
          />
        </div>
        {WEIGHT_LABELS.map(({ key, label, hint }) => (
          <div key={key} style={{ marginBottom: 12 }}>
            <div className="row between">
              <span className="small-text">{label}</span>
              <span className="badge">{settings.customWeights[key].toFixed(2)}</span>
            </div>
            <input
              type="range"
              min={0}
              max={WEIGHT_MAX}
              step={0.05}
              value={settings.customWeights[key]}
              aria-label={label}
              onChange={(event) =>
                update({
                  customWeights: { ...settings.customWeights, [key]: Number(event.target.value) },
                })
              }
              style={{ width: '100%', minHeight: 44 }}
            />
            <span className="tiny muted">{hint}</span>
          </div>
        ))}
        <button
          type="button"
          className="btn small"
          onClick={() => void store.updateSettings(() => ({ customWeights: { ...DEFAULT_WEIGHTS } }))}
        >
          既定値に戻す
        </button>
      </Accordion>

      <Accordion
        group="settings"
        icon="spark"
        title="最適化エンジン"
        note={`探索 ${settings.optimizer.timeLimitMs} ms ・ Beam ${settings.optimizer.beamWidth}`}
      >
        <div className="field">
          <span>探索時間の上限 (ミリ秒)</span>
          <div className="row between">
            <span className="tiny muted">短いほど速く、長いほど高品質</span>
            <Stepper
              label="探索時間の上限"
              value={settings.optimizer.timeLimitMs / 100}
              min={2}
              max={60}
              format={(value) => `${value * 100}`}
              onChange={(next) =>
                update({ optimizer: { ...settings.optimizer, timeLimitMs: next * 100 } })
              }
            />
          </div>
        </div>

        <div className="field">
          <span>Beam 幅</span>
          <div className="row between">
            <span className="tiny muted">候補保持数。大きいほど高品質・低速</span>
            <Stepper
              label="Beam 幅"
              value={settings.optimizer.beamWidth}
              min={4}
              max={256}
              onChange={(next) => update({ optimizer: { ...settings.optimizer, beamWidth: next } })}
            />
          </div>
        </div>

        <RadioCards
          label="既定の公平性範囲"
          columns={2}
          value={settings.optimizer.fairnessScope}
          options={[
            { key: 'today', label: '今回のみ' },
            { key: 'season', label: 'シーズン込み' },
          ]}
          onChange={(next: AppSettings['optimizer']['fairnessScope']) =>
            update({ optimizer: { ...settings.optimizer, fairnessScope: next } })
          }
        />

        <button
          type="button"
          className="btn small"
          // 関数で渡す: 画面で既定値に見えている項目も含めて、すべてを既定値にする。
          onClick={() => void store.updateSettings(() => ({ optimizer: { ...DEFAULT_OPTIMIZER_SETTINGS } }))}
        >
          既定値に戻す
        </button>
      </Accordion>

      <Card title="このアプリについて">
        <p className="small-text muted" style={{ marginTop: 0 }}>
          Darts League Order Optimizer — オフライン対応の PWA です。ネットワークが無くても、登録済みデータの参照・オーダー生成・編集ができます。
        </p>
        <p className="tiny muted">
          Rating 未入力は 0 として扱わず、参加者の既知 Rating の中央値を暫定値として評価します。出場不可・最大出場回数・ロック・禁止ペアは絶対条件であり、違反する配置は生成しません。
        </p>
        <div className="row between" style={{ marginTop: 8 }}>
          <span className="small-text muted">アプリバージョン</span>
          <span className="small-text" data-testid="app-version">v{__APP_VERSION__}</span>
        </div>
        <div style={{ marginTop: 8 }}>
          <button
            type="button"
            className="btn small ghost"
            style={{ padding: '10px 0', minHeight: 44, width: '100%', textAlign: 'left' }}
            onClick={() => setShowChangelog(true)}
            aria-label="更新履歴を見る"
          >
            <span className="row between" style={{ width: '100%' }}>
              <span className="small-text">更新履歴を見る</span>
              <span aria-hidden="true">›</span>
            </span>
          </button>
        </div>
        <p className="tiny muted" style={{ marginTop: 8, marginBottom: 0, textAlign: 'right' }}>
          © 2026 Chihiro Hashimoto
        </p>
      </Card>

      <Card title="全データの削除" className="danger-card">
        <p className="small-text">
          この端末のチーム・メンバー・フォーマット・ペア設定・履歴と、観戦・分析の設定、表示設定、キャッシュをすべて削除し、最初の画面に戻ります。取り消せません。引き継ぐ場合は、先に上の「JSON エクスポート」で書き出してください。
        </p>
        <button type="button" className="btn small danger" onClick={() => {
          setResetFailure(null);
          setConfirmReset(true);
        }}>
          全データ削除
        </button>
      </Card>

      {pendingImport ? (
        <ConfirmDialog
          title="JSON をインポート"
          message={`この端末のデータをすべて、ファイルの内容に置き換えます (追加ではありません)。チーム ${pendingImport.snapshot.teams.length} 件 / メンバー ${pendingImport.snapshot.players.length} 名 / フォーマット ${pendingImport.snapshot.formats.length} 件。`}
          confirmLabel="置き換える"
          destructive
          children={
            <>
              {pendingImport.warnings.length > 0 ? <NoticeList tone="warn" title="注意" items={pendingImport.warnings} /> : null}
              <div className="restore-compare" data-testid="restore-compare">
                <BackupContents title="いまの端末のデータ (消えます)" snapshot={pendingImport.seen} />
                <BackupContents title="ファイルの内容 (置き換え後)" snapshot={pendingImport.snapshot} />
              </div>
              {unsavedLoss}
              {pendingImport.refused ? (
                <p className="notice danger" role="alert">
                  {pendingImport.refused}
                </p>
              ) : null}
            </>
          }
          onCancel={() => setPendingImport(null)}
          onConfirm={() => void restore(pendingImport)}
        />
      ) : null}

      {showChangelog ? <ChangelogSheet onClose={() => setShowChangelog(false)} /> : null}

      {confirmReset ? (
        <ConfirmDialog
          title="全データを削除"
          message="League Order がこの端末に保存した次のデータをすべて削除し、最初の画面に戻ります。この操作は取り消せません。必要なら先に JSON エクスポートしてください。"
          confirmLabel="削除する"
          destructive
          onCancel={() => setConfirmReset(false)}
          onConfirm={() => void eraseEverything()}
        >
          <ul className="small-text">
            {RESET_TARGETS.map((target) => (
              <li key={target}>{target}</li>
            ))}
          </ul>
          <p className="small-text muted">同じ場所にある別のアプリ (01 Arrangement Support) のデータと、オフラインで開くためのアプリ本体は残します。別のタブで開いている場合は、先に閉じてください。</p>
          {unsavedLoss}
          {resetFailure ? (
            <p className="notice danger" role="alert">
              {resetFailure}
            </p>
          ) : null}
        </ConfirmDialog>
      ) : null}
    </>
  );
}

function NoticeList({ tone, title, items, children }: { tone: 'warn' | 'danger'; title: string; items: readonly string[]; children?: React.ReactNode }): React.JSX.Element {
  return (
    <div className={`notice ${tone}`} role={tone === 'danger' ? 'alert' : 'status'} style={{ marginTop: 8 }}>
      <div>
        <strong>{title}</strong>
        <ul>
          {items.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
        {children}
      </div>
    </div>
  );
}

type BackupSnapshot = Parameters<ReturnType<typeof useAppStore>['replaceEverything']>[0];

/** What a backup holds, in counts: the data on this device, or the data in a chosen file. */
function BackupContents({ title, snapshot }: { title: string; snapshot: BackupSnapshot }): React.JSX.Element {
  const rows: [string, number, string][] = [
    ['チーム', snapshot.teams.length, '件'],
    ['メンバー (助っ人を除く)', snapshot.players.filter((player) => !player.guest).length, '名'],
    ['フォーマット', snapshot.formats.length, '件'],
    ['ペア設定', snapshot.pairs.length, '件'],
    ['保存・確定したオーダー', snapshot.orders.length, '件'],
    ['シーズン累計へ反映済み', snapshot.seasonCommits.length, '件'],
    ['注目選手', snapshot.settings.followed?.length ?? 0, '名'],
    ['分析の比較条件', snapshot.settings.analyticsCompare?.length ?? 0, '件'],
    ['リーグ規則の回答', Object.keys(snapshot.settings.ruleAnswers ?? {}).length, '件'],
  ];
  return (
    <table className="backup-contents small-text" data-testid="backup-contents">
      <caption>{title}</caption>
      <tbody>
        {rows.map(([label, count, unit]) => (
          <tr key={label}>
            <th scope="row">{label}</th>
            <td className="num">
              {count} {unit}
            </td>
          </tr>
        ))}
        <tr>
          <th scope="row">チーム名</th>
          <td>{snapshot.teams.map((team) => team.name).join('、') || '—'}</td>
        </tr>
        <tr>
          <th scope="row">観戦の対象</th>
          <td>{snapshot.settings.watch?.title ?? '—'}</td>
        </tr>
        <tr>
          <th scope="row">自分</th>
          <td>{snapshot.settings.me?.name ?? '—'}</td>
        </tr>
      </tbody>
    </table>
  );
}
