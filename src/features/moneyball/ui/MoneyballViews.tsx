import { useEffect, useState } from 'react';
import { Sheet } from '../../../components/ui';
import { divisionLabel } from '../../../domain/n01/division';
import { Sparkline } from '../../matches/ui/PlayerCard';
import { matchesQuery } from '../../matches/ui/rankingList';
import { formatClock } from '../../matches/ui/useMatchContext';
import { DEFAULT_MIN_MATCHES, DIVISION_ELO_STEP, INITIAL_ELO, SOFT_RESET_KEEP, UPSET_ELO_DIFF_THRESHOLD } from '../config';
import type { MoneyballTag, PlayerMoneyballMetrics } from '../types';
import type { MoneyballView } from '../useMoneyball';
import { EloHelpSheet } from './EloHelpSheet';

const TAG_LABEL: Record<MoneyballTag, string> = {
  giant_killer: 'ジャイアントキラー',
  clutch_winner: '接戦に強い',
  high_firepower: '高火力',
  tough_schedule: '強敵と多く対戦',
};

export type EloScope = 'cumulative' | 'season';

/** 「2026 ATDO DARTS LEAGUE 3rd」→「2026 3rd」、「２０２６年度後期」→「2026 後期」。読み取れなければそのまま。 */
export function seasonShortLabel(title: string): string {
  const found = /(\d{4}).*?(\d+(?:st|nd|rd|th)|[前中後]期)/iu.exec(title.normalize('NFKC'));
  return found ? `${found[1]} ${found[2]}` : title;
}
/** 「Aディビジョン」→「A」、「Division AA (水)」→「AA (水)」。 */
const divisionShort = (title: string): string => title.replace(/\s*(ディビジョン|division)$|^division\s+/iu, '');

const signed = (value: number, digits: number): string => `${value > 0 ? '+' : ''}${value.toFixed(digits)}`;
const percent = (wins: number, games: number): string => (games ? `${Math.round((wins / games) * 100)}%` : '—');

type SortKey = 'elo' | 'giant' | 'clutch' | 'sos';

const SORTS: Record<SortKey, { label: React.ReactNode; value: (p: PlayerMoneyballMetrics) => number | null; show: (p: PlayerMoneyballMetrics) => string; detail: (p: PlayerMoneyballMetrics) => string }> = {
  elo: { label: '総合Elo', value: (p) => p.elo, show: (p) => p.elo.toFixed(0), detail: (p) => `直近 ${signed(p.lastDelta, 1)}` },
  giant: { label: <>ジャイアント<wbr />キラー</>, value: (p) => p.upsetPoints, show: (p) => `${p.upsetPoints.toFixed(2)}pt`, detail: (p) => `対格上 ${p.upsetWins}勝/${p.upsetGames}試合` },
  clutch: {
    label: '勝負強さ',
    value: (p) => p.overperformance,
    show: (p) => (p.overperformance === null ? '—' : signed(p.overperformance, 0)),
    detail: (p) => `接戦 ${p.deciderWins}勝/${p.deciderGames}試合`,
  },
  sos: { label: '対戦強度', value: (p) => p.sos, show: (p) => p.sos.toFixed(0), detail: (p) => `Elo ${p.elo.toFixed(0)}` },
};

function Tags({ tags }: { tags: MoneyballTag[] }): React.JSX.Element {
  return (
    <>
      {tags.map((tag) => (
        <span key={tag} className="badge accent">
          {TAG_LABEL[tag]}
        </span>
      ))}
    </>
  );
}

function Status({ view }: { view: MoneyballView }): React.JSX.Element {
  return (
    <>
      {view.notice ? (
        <p className="small-text notice warn" role="status">
          {view.notice}
          {view.retry ? (
            <>
              {' '}
              <button type="button" className="linklike" onClick={view.retry}>
                再試行
              </button>
            </>
          ) : null}
        </p>
      ) : null}
      {view.isStale ? (
        <p className="small-text notice info" role="status" data-testid="moneyball-stale">
          {view.title ? `「${view.title}」の` : ''}{view.savedAt ? `${formatClock(view.savedAt)} に取得した` : '取得時刻の分からない'}結果を表示しています{view.loading ? ` (${view.progress ?? '最新を取得中…'})` : ' (最新とは限りません)'}。
        </p>
      ) : null}
    </>
  );
}

export function MoneyballStats({
  view,
  onPlayer,
  scope = 'season',
  onScope,
  seasonCount = null,
}: {
  view: MoneyballView;
  onPlayer?: (player: { oid: string; name: string; teamId: string | null }) => void;
  /** 通算 (直近のシーズン) か、画面で選んだシーズンだけか。切り替えは `onScope` があるときだけ出す (1 シーズンだけのリーグには出さない)。 */
  scope?: EloScope;
  onScope?: (scope: EloScope) => void;
  /** 通算に入るシーズンの数。読み終えるまで `null`。 */
  seasonCount?: number | null;
}): React.JSX.Element {
  const [sort, setSort] = useState<SortKey>('elo');
  const [showAll, setShowAll] = useState(false);
  const [team, setTeam] = useState('');
  const [division, setDivision] = useState('');
  const [query, setQuery] = useState('');
  const [help, setHelp] = useState(false);
  /** 今期未出場の選手の Elo+ カード (今期の成績がないので、選手カードは開かない)。 */
  const [dormant, setDormant] = useState<{ oid: string; name: string } | null>(null);
  // 戻る・進むで一覧が隠れてもモーダルが残らないように閉じる (リーグの選択シートと同じ)。
  useEffect(() => {
    if (!help && !dormant) return;
    const close = (): void => {
      setHelp(false);
      setDormant(null);
    };
    window.addEventListener('popstate', close);
    return () => window.removeEventListener('popstate', close);
  }, [help, dormant]);
  // 通算と今シーズンではディビジョン・チームの並びが違うので、絞り込みは持ち越さない (並び替え・全選手は保つ)。
  const pickScope = (next: EloScope): void => {
    if (next !== scope) {
      setTeam('');
      setDivision('');
    }
    onScope?.(next);
  };
  const players = view.result?.players ?? [];
  const divided = view.divisions.length > 1;
  // 今の季にないディビジョン・チームを選んでいたら「すべて」にする。
  const group = divided && view.divisions[Number(division)] !== undefined ? division : '';
  const inGroup = players.filter((p) => !group || p.division === Number(group));
  const teamIds = [...new Set(inGroup.map((p) => p.teamId))].sort((a, b) => (view.teams.get(a) ?? a).localeCompare(view.teams.get(b) ?? b, 'ja'));
  const chosen = teamIds.includes(team) ? team : '';
  const { value, show, detail } = SORTS[sort];
  const shown = inGroup.filter((p) => showAll || p.matches >= DEFAULT_MIN_MATCHES);
  const rows = shown
    // 順位は下で `shown` から数えるので、名前で絞っても変わらない。
    .filter((p) => (!chosen || p.teamId === chosen) && matchesQuery(p.name, query))
    .sort((a, b) => (value(b) ?? -Infinity) - (value(a) ?? -Infinity) || b.elo - a.elo || (a.key < b.key ? -1 : 1));
  const skipped = Object.values(view.result?.skipped ?? {}).reduce((sum, n) => sum + n, 0);
  const info = view.result?.cumulative;
  const latest = info?.seasons[info.seasons.length - 1];

  return (
    <section className="moneyball-stats" data-testid="moneyball-stats" aria-labelledby="moneyball-title">
      {/* 見出しは上の切替ボタンと同じ文字なので、読み上げ用だけにする。 */}
      <h3 id="moneyball-title" className="visually-hidden">
        Elo+
      </h3>
      {/* 説明のボタンは切替と同じ行に置く: 行を増やさない (360×800 で 1 位を画面内に)。 */}
      <div className="moneyball-scope-row">
        {onScope ? (
          <div className="chip-row moneyball-scope" role="group" aria-label="集計の範囲">
            <button type="button" className="chip" aria-pressed={scope === 'cumulative'} onClick={() => pickScope('cumulative')}>
              通算{seasonCount ? `（直近${seasonCount}季）` : ''}
            </button>
            <button type="button" className="chip" aria-pressed={scope === 'season'} onClick={() => pickScope('season')}>
              今シーズン
            </button>
          </div>
        ) : null}
        <button type="button" className="btn small outline moneyball-help" aria-haspopup="dialog" onClick={() => setHelp(true)}>
          Elo算出定義
        </button>
      </div>
      {help ? <EloHelpSheet onClose={() => setHelp(false)} /> : null}
      {dormant ? (
        <Sheet title={dormant.name} onClose={() => setDormant(null)}>
          <MoneyballSection view={view} oid={dormant.oid} />
        </Sheet>
      ) : null}
      <p className="small-text muted">
        {scope === 'cumulative' && info?.connected
          ? `直近${info.seasons.length}シーズン通算（${divided ? '昇降格連動・' : ''}参考指標）。n01公式レートではなく独自算出した指標です。`
          : `n01公式レートではなく独自算出した参考指標です。${divided ? '別ディビジョンの値は比較できません。' : ''}`}
      </p>
      {info?.connected && divided && info.divisionAverages.length > 1 ? (
        <p className="tiny muted" data-testid="moneyball-division-averages">
          {info.divisionAverages.map((d) => `${divisionShort(info.divisions[d.division])}平均 ${d.average.toFixed(0)}`).join(' / ')}
        </p>
      ) : null}
      <Status view={view.listNotice === undefined ? view : { ...view, notice: view.listNotice }} />
      {!view.result ? (
        <p className="small-text muted" role="status">
          {view.loading ? (view.progress ?? '集計中…') : '表示できる結果がありません。'}
        </p>
      ) : (
        <>
          <div className="moneyball-sorts" role="group" aria-label="並び替え">
            {(Object.keys(SORTS) as SortKey[]).map((key) => (
              <button key={key} type="button" className="chip" aria-pressed={sort === key} onClick={() => setSort(key)}>
                {/* ボタンは flex なので、ラベルは 1 つの要素にまとめて中で折り返す。 */}
                <span>{SORTS[key].label}</span>
              </button>
            ))}
          </div>
          <div className="moneyball-filters">
            {divided ? (
              <label className="field">
                <span>ディビジョン</span>
                <select value={group} onChange={(event) => setDivision(event.target.value)}>
                  <option value="">すべて</option>
                  {view.divisions.map((title, i) => (
                    <option key={i} value={i}>
                      {divisionLabel(title)}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <label className="field">
              <span>チーム</span>
              <select value={chosen} onChange={(event) => setTeam(event.target.value)}>
                <option value="">すべて</option>
                {teamIds.map((id) => (
                  <option key={id} value={id}>
                    {view.teams.get(id) ?? id}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="moneyball-search">
            <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="選手名で検索" aria-label="選手名で検索" enterKeyHint="search" autoComplete="off" />
            {query ? (
              <button
                type="button"
                className="btn small outline"
                aria-label="検索をクリア"
                onClick={(event) => {
                  setQuery('');
                  // ボタンは消えるので、入力欄にフォーカスを戻す。
                  (event.currentTarget.previousElementSibling as HTMLInputElement).focus();
                }}
              >
                ×
              </button>
            ) : null}
          </div>
          <label className="small-text row" style={{ gap: 6, alignItems: 'center', minHeight: 44 }}>
            <input type="checkbox" checked={showAll} onChange={(event) => setShowAll(event.target.checked)} />
            全選手を表示 (既定は{DEFAULT_MIN_MATCHES}試合以上)
          </label>
          <p className="tiny muted" hidden={sort === 'elo'}>
            {sort === 'giant' ? `対戦前の平均Eloが${UPSET_ELO_DIFF_THRESHOLD}以上高い相手への勝利を、人数の重みと期待勝率で加点します。` : null}
            {sort === 'clutch' ? `Elo の順位と 3DA の順位の差 (${!divided || (scope === 'cumulative' && info?.connected) ? 'リーグ全体' : '同じディビジョン内'}の百分位)。プラスは 3DA の割に勝っている選手です。接戦は、最後の 1 Leg で決まった試合です。` : null}
            {sort === 'sos' ? '対戦相手の対戦前 Elo の平均 (人数の重み付き)。' : null}
          </p>
          {/* 常に置く: 入力中に 0 件になったことが読み上げられる。 */}
          <div role="status">{rows.length === 0 ? <p className="small-text muted">条件に合う選手がいません。</p> : null}</div>
          <ol className="moneyball-list">
            {rows.map((p) => {
              // ディビジョンかチームで絞っているときの順位は、その選手のディビジョン内の順位 (所属が分からなければ出さない)。
              const inside = divided && (group || chosen);
              const peers = inside ? shown.filter((other) => other.division === p.division) : shown;
              const placed = p.division !== null && view.divisions[p.division] !== undefined;
              const rank = value(p) === null || (inside && !placed) ? '—' : peers.filter((other) => (value(other) ?? -Infinity) > value(p)!).length + 1;
              return (
                <li key={p.key} data-testid="moneyball-row">
                  <span className="moneyball-rank">{rank}</span>
                  <span className="grow">
                    <span className="moneyball-name">
                      {p.playerId && latest && p.lastSeasonId !== latest.id ? (
                        <button type="button" className="linklike" aria-haspopup="dialog" onClick={() => setDormant({ oid: p.playerId!, name: p.name })}>
                          {p.name}
                        </button>
                      ) : onPlayer && p.playerId ? (
                        <button type="button" className="linklike" onClick={() => onPlayer({ oid: p.playerId!, name: p.name, teamId: p.lastTeamId ?? p.teamId })}>
                          {p.name}
                        </button>
                      ) : (
                        <strong>{p.name}</strong>
                      )}
                      {p.matches < DEFAULT_MIN_MATCHES ? <span className="badge warn">暫定</span> : null}
                      <Tags tags={p.tags} />
                    </span>
                    <span className="tiny muted moneyball-sub">
                      <span>{view.teams.get(p.teamId) ?? p.teamId}</span>
                      {divided && !group && p.division !== null && view.divisions[p.division] !== undefined ? <span>{divisionLabel(view.divisions[p.division])}</span> : null}
                      <span>{p.matches}試合</span>
                      <span>{detail(p)}</span>
                      {latest && p.lastSeasonId !== latest.id ? <span>最終: {seasonShortLabel(p.lastSeasonTitle ?? '')}</span> : null}
                    </span>
                  </span>
                  <strong className="moneyball-value">{show(p)}</strong>
                </li>
              );
            })}
          </ol>
          {/* 既定の並び (総合Elo) の説明は一覧の下に置く: 360×800 で 1 位を画面内に。 */}
          <p className="tiny muted">
            {view.result.matchCount}試合を集計{skipped ? ` (人数不足・未終了などの${skipped}試合は除外)` : ''}{info?.cardGaps ? ` (ほかに、公式結果より記録の少ないカードが${info.cardGaps}件)` : ''}。試合はゲーム (シングルス・ダブルス・ガロンの 1 枠) を数えます。
            {divided ? `初期値は所属ディビジョンの基準値 (中央 ${INITIAL_ELO}、隣との差 ${DIVISION_ELO_STEP}点。上下関係が分からなければ一律 ${INITIAL_ELO})。` : `初期値 ${INITIAL_ELO}。`}
            {scope === 'cumulative' ? `シーズンの切れ目で、${divided ? '新しい所属の基準値' : INITIAL_ELO}との差を ${SOFT_RESET_KEEP * 100}% にして引き継ぎます。` : 'シーズンごとにリセットします。'}
          </p>
        </>
      )}
    </section>
  );
}

/** 選手カードの「Elo+ 指標」。 */
export function MoneyballSection({ view, oid }: { view: MoneyballView; oid: string }): React.JSX.Element {
  const p = view.result?.players.find((entry) => entry.playerId === oid.trim());
  const info = view.result?.cumulative;
  const division = p?.division != null ? info?.divisions[p.division] : undefined;
  return (
    <div className="moneyball-card" data-testid="moneyball-card">
      <h3 className="section-mini">
        Elo+ 指標{info ? '（通算）' : ''} {p && p.matches < DEFAULT_MIN_MATCHES ? <span className="badge warn">暫定</span> : null}
      </h3>
      <Status view={view} />
      {p ? (
        <>
          <div className="pc-top">
            <div>
              <span className="muted small-text">{info ? '通算Elo' : '総合Elo'} (直近 {signed(p.lastDelta, 1)})</span>
              <div className="pc-big">{p.elo.toFixed(0)}</div>
            </div>
            <Sparkline values={p.history} label={info ? '通算Elo の推移' : '総合Elo の推移'} breaks={p.seasonBreaks} />
          </div>
          {info ? (
            <p className="tiny muted" data-testid="moneyball-last-season">
              最終出場: {seasonShortLabel(p.lastSeasonTitle ?? '')} / {p.teamId}
              {division ? ` / ${divisionLabel(division)}` : ''}。グラフの薄い縦線はシーズンの境界 (全 {info.seasons.length} シーズン)。
            </p>
          ) : null}
          <dl className="pc-grid">
            <div>
              <dt>対格上</dt>
              <dd>
                {p.upsetWins}勝/{p.upsetGames}試合 <span className="muted">({percent(p.upsetWins, p.upsetGames)})</span>
              </dd>
            </div>
            <div>
              <dt>Upset pt</dt>
              <dd>{p.upsetPoints.toFixed(2)}</dd>
            </div>
            <div>
              <dt>対戦強度 (SoS)</dt>
              <dd>{p.sos.toFixed(0)}</dd>
            </div>
            <div>
              <dt>勝負強さ</dt>
              <dd>{p.overperformance === null ? '—' : signed(p.overperformance, 0)}</dd>
            </div>
            <div>
              <dt>接戦勝率</dt>
              <dd>
                {percent(p.deciderWins, p.deciderGames)} <span className="muted">({p.deciderGames}試合)</span>
              </dd>
            </div>
          </dl>
          {p.tags.length ? (
            <p className="chip-row">
              <Tags tags={p.tags} />
            </p>
          ) : null}
        </>
      ) : (
        <p className="small-text muted">{view.loading ? '集計中…' : '集計対象の試合がありません。'}</p>
      )}
      <p className="muted tiny">n01公式レートではなく、リーグ戦データから独自算出した参考指標です。</p>
    </div>
  );
}
