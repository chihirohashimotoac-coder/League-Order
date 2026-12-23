/**
 * 通算 (複数シーズン) の同一人物。n01 の `oid` はシーズンをまたぐと変わることがあるので、同じ `oid` に加えて、
 * 分析画面の照合 (`analytics/personLink.ts`: 会員ID `opid`、なければ同じチーム・同じ氏名・隣り合う季で 1 人) を使う。
 * ここでは取り消せないので、分析画面の改姓の推定は使わず、氏名が同じ行だけをまとめる。
 */
import { sharedOpids, unprovenOpids } from '../../domain/n01/identity';
import { fullName, linkPeople } from '../analytics/personLink';
import { validateMatch } from './normalize';
import type { CumulativeSeasonInput } from './cumulative';

/** 「【助っ人】」などの付記は照合で名前に含めない (同じ人でも季ごとに表記が変わる)。 */
const GUEST_MARK = /[【[(（]\s*(?:助っ人|助人|助|ゲスト|guest|helper|代打)\s*[】\])）]/giu;

/** 置き換える `oid` → 同じ人の、いちばん新しいシーズンの `oid`。`seasons`: 古い順。 */
export function samePersonOids(seasons: readonly CumulativeSeasonInput[]): Map<string, string> {
  const { people } = linkPeople(
    [...seasons].reverse().map((season) => {
      const members = season.members?.map((m) => ({ ...m, name: m.name.normalize('NFKC').replace(GUEST_MARK, '').trim() })) ?? null;
      return {
        tournamentId: season.tournamentId,
        title: season.title,
        teams: season.teams.map(([teamId, name]) => ({ teamId, name })),
        players: members ?? [],
        roster: null,
        // 名簿を読めていないシーズンは、何も証明しない。
        coverage: { complete: members !== null, missing: [], extra: [] },
        sharedOpidSet: members ? sharedOpids(members) : unprovenOpids(),
      };
    }),
  );

  const played = new Map<string, Set<number>>();
  /** `oid` が最後に現れたシーズン。同じシーズンなら、名簿だけより出場したほうを代表にする。 */
  const newest = new Map<string, number>();
  const seen = (oid: string, rank: number): void => void newest.set(oid, Math.max(rank, newest.get(oid) ?? -1));
  seasons.forEach((season, index) => {
    for (const m of season.members ?? []) seen(m.oid, index * 2);
    // 出場は Elo に数えるゲームだけ (未開始の参加予定は出場ではない)。
    for (const match of season.matches.filter((m) => !validateMatch(m))) {
      for (const player of [...match.teamA.players, ...match.teamB.players]) {
        const oid = player.playerId?.trim();
        if (!oid) continue;
        seen(oid, index * 2 + 1);
        played.set(oid, (played.get(oid) ?? new Set()).add(index));
      }
    }
  });

  const parent = new Map<string, string>();
  const find = (oid: string): string => (parent.has(oid) ? find(parent.get(oid)!) : oid);
  const sameName = [...people.values()].flatMap((entries) => {
    const byName = new Map<string, string[]>();
    for (const { row } of entries) {
      const name = fullName(row.name);
      // 付記だけの氏名は、誰のことか分からないのでまとめない。
      if (name) byName.set(name, [...(byName.get(name) ?? []), row.oid]);
    }
    return [...byName.values()];
  });
  for (const [first, ...rest] of sameName) {
    for (const oid of rest) {
      const a = find(first);
      const b = find(oid);
      const mine = played.get(a) ?? new Set<number>();
      const theirs = [...(played.get(b) ?? [])];
      // 同じシーズンに両方が出場していれば、別の人かもしれないのでまとめない。
      if (a === b || theirs.some((season) => mine.has(season))) continue;
      parent.set(b, a);
      played.set(a, new Set([...mine, ...theirs]));
    }
  }

  const merged = [...new Set([...parent.keys(), ...parent.values()])];
  const latest = new Map<string, string>();
  for (const oid of merged) {
    const held = latest.get(find(oid));
    if (held === undefined || (newest.get(oid) ?? -1) > (newest.get(held) ?? -1)) latest.set(find(oid), oid);
  }
  return new Map(merged.map((oid): [string, string] => [oid, latest.get(find(oid))!]).filter(([from, to]) => from !== to));
}
