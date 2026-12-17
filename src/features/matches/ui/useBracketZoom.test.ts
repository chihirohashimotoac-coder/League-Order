import { describe, expect, it } from 'vitest';
import { ZOOM_MAX, ZOOM_MIN, clampZoom, scrollToKeep, stepZoom } from './useBracketZoom';

describe('トーナメント表の倍率', () => {
  it('範囲に収め、小数 2 桁に丸める', () => {
    expect(clampZoom(0.1)).toBe(ZOOM_MIN);
    expect(clampZoom(9)).toBe(ZOOM_MAX);
    expect(clampZoom(1.23456)).toBe(1.23);
  });

  it('ボタンは段を一つずつ動き、ピンチの途中の倍率からも隣の段へ', () => {
    expect(stepZoom(1, 1)).toBe(1.25);
    expect(stepZoom(1, -1)).toBe(0.8);
    expect(stepZoom(1.1, 1)).toBe(1.25);
    expect(stepZoom(1.1, -1)).toBe(1);
    expect(stepZoom(ZOOM_MAX, 1)).toBe(ZOOM_MAX);
    expect(stepZoom(ZOOM_MIN, -1)).toBe(ZOOM_MIN);
  });

  it('指の間の点 (表の座標) を、同じ画面の位置に残すスクロール量', () => {
    // 倍率 1 で枠の左から 100px に見えていた表の 300px の点を、倍率 2 でも枠の左から 100px に。
    expect(scrollToKeep(300, 2, 100)).toBe(500);
    // 左端より手前にはスクロールしない。
    expect(scrollToKeep(10, 0.5, 100)).toBe(0);
  });
});
