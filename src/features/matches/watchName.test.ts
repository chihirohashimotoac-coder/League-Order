import { describe, expect, it } from 'vitest';
import { watchName } from './watchName';

/**
 * 観戦対象の表示名 (U-06): ID が一致する正式名だけを使う。確認できなければ ID と分かる形で出す。
 * 別のリーグ・大会の名前、シーズン名からの推測は使わない。新しい取得はしない。
 */

const league = (id: string, title = id) => ({ kind: 'league' as const, id, title });
const tournament = (id: string, title = id) => ({ kind: 'tournament' as const, id, title });

describe('watchName', () => {
  it('対象自身の名前があればそれ (保存・検索結果で選んだもの)', () => {
    expect(watchName(league('lg_Zeta_1234', 'Zeta League'), {})).toEqual({ name: 'Zeta League', idOnly: false });
  });

  it('ID だけのリーグは、ID が一致する保存・チーム連携・よく使われるリーグの名前で補う', () => {
    expect(watchName(league('lg_Zeta_1234'), { saved: league('lg_Zeta_1234', 'Zeta League') })).toEqual({ name: 'Zeta League', idOnly: false });
    expect(watchName(league('lg_Zeta_1234'), { teamLeagues: [{ leagueId: 'lg_Other_1', leagueTitle: 'Other' }, { leagueId: 'lg_Zeta_1234', leagueTitle: 'Zeta (チーム連携)' }] })).toEqual({ name: 'Zeta (チーム連携)', idOnly: false });
    expect(watchName(league('lg_l3hI_3397'), {})).toEqual({ name: 'ATDO', idOnly: false });
  });

  it('別のリーグの名前は使わない。名前を確認できなければ ID と分かる形 (正式名に見せない)', () => {
    const shown = watchName(league('lg_Zeta_1234'), { saved: league('lg_Other_1', 'Other'), teamLeagues: [{ leagueId: 'lg_Other_1', leagueTitle: 'Other' }], hub: { id: 'lg_Zeta_1234', title: 'Zeta 2026 1st' } });
    expect(shown).toEqual({ name: 'lg_Zeta_1234', idOnly: true });
  });

  it('保存・連携の名前が ID と同じ (名前を取れなかった保存) なら補わない', () => {
    expect(watchName(league('lg_Zeta_1234'), { saved: league('lg_Zeta_1234'), teamLeagues: [{ leagueId: 'lg_Zeta_1234', leagueTitle: '' }] })).toEqual({ name: 'lg_Zeta_1234', idOnly: true });
  });

  it('大会は、読めた大会文書の名前 (ID が一致するときだけ) を優先する', () => {
    expect(watchName(tournament('t_Tour_0001', '大会'), { hub: { id: 't_Tour_0001', title: 'Autumn Open' } })).toEqual({ name: 'Autumn Open', idOnly: false });
    expect(watchName(tournament('t_Tour_0001', 'Autumn (保存時)'), { hub: { id: 't_Tour_0001', title: 'Autumn Open' } })).toEqual({ name: 'Autumn Open', idOnly: false });
    // 前に見ていた大会の名前 (古い応答) は使わない。
    expect(watchName(tournament('t_Tour_0002', '大会'), { hub: { id: 't_Tour_0001', title: 'Autumn Open' } })).toEqual({ name: 't_Tour_0002', idOnly: true });
    expect(watchName(tournament('t_Tour_0002', '大会'), { saved: tournament('t_Tour_0002', 'Winter Cup') })).toEqual({ name: 'Winter Cup', idOnly: false });
  });
});
