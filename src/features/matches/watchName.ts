import type { WatchSettings } from '../../domain/types';
import { KNOWN_LEAGUES } from '../../integrations/n01/leagueRegistry';

/** 表示名。`idOnly` は正式名を確認できず ID を出すとき (画面では「ID」と添えて、名前に見せない)。 */
export interface WatchName {
  name: string;
  idOnly: boolean;
}

/** 名前の手がかり: どれも既に持っているもの (新しい取得はしない)。 */
export interface WatchNameSources {
  /** 読めた大会文書の名前 (TournamentHub の onTitle)。 */
  hub?: { id: string; title: string } | null;
  /** この端末に保存中の観戦対象。 */
  saved?: WatchSettings | null;
  /** チームの n01 連携リーグ。 */
  teamLeagues?: readonly { leagueId: string; leagueTitle: string }[];
}

// 名前が取れなかったときに入る値 (ID そのもの・大会の仮の名前) は名前として使わない。
const named = (title: string | undefined, id: string): string | null => {
  const trimmed = title?.trim();
  return trimmed && trimmed !== id && trimmed !== '大会' ? trimmed : null;
};

/**
 * 観戦対象の表示名 (U-06)。ID が一致する正式名だけを使い、別の対象の名前やシーズン名からは推測しない。
 * 大会は読めた大会文書の名前を優先する (保存時の名前より新しい)。
 */
export function watchName(target: WatchSettings, sources: WatchNameSources): WatchName {
  const { id } = target;
  const same = sources.saved && sources.saved.kind === target.kind && sources.saved.id === id ? sources.saved.title : undefined;
  const candidates =
    target.kind === 'tournament'
      ? [sources.hub?.id === id ? sources.hub.title : undefined, target.title, same]
      : [target.title, same, ...(sources.teamLeagues ?? []).filter((link) => link.leagueId === id).map((link) => link.leagueTitle), KNOWN_LEAGUES.find((entry) => entry.leagueId === id)?.title];
  for (const candidate of candidates) {
    const name = named(candidate, id);
    if (name) return { name, idOnly: false };
  }
  return { name: id, idOnly: true };
}

/** 文字だけで出す場所 (アクセシブルネーム・「戻る」の文言) 用。 */
export const watchNameText = (shown: WatchName): string => (shown.idOnly ? `ID ${shown.name}` : shown.name);
