import { describe, expect, it } from 'vitest';
import { useRef } from 'react';
import { render, screen } from '@testing-library/react';
import { ZOOM_MAX, ZOOM_MIN, clampZoom, scrollToKeep, stepZoom, useBracketZoom } from './useBracketZoom';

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

describe('Safari のジェスチャー (gesturestart)', () => {
  function Bracket(): React.JSX.Element {
    const box = useRef<HTMLDivElement | null>(null);
    const grid = useRef<HTMLDivElement | null>(null);
    useBracketZoom(box, grid, true);
    return (
      <div ref={box} data-testid="box">
        <div ref={grid} />
      </div>
    );
  }
  const gesture = (x: number, y: number): Event => Object.assign(new Event('gesturestart', { cancelable: true }), { clientX: x, clientY: y });

  it('中心が枠の中なら止め、枠の外なら止めない (枠をまたぐピンチのページ拡大は妨げない)', () => {
    render(<Bracket />);
    const box = screen.getByTestId('box');
    box.getBoundingClientRect = () => ({ left: 0, top: 100, right: 300, bottom: 400, width: 300, height: 300, x: 0, y: 100, toJSON: () => ({}) });
    const inside = gesture(150, 250);
    box.dispatchEvent(inside);
    expect(inside.defaultPrevented).toBe(true);
    const across = gesture(150, 80);
    box.dispatchEvent(across);
    expect(across.defaultPrevented).toBe(false);
  });
});
