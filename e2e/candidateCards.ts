import type { Page } from '@playwright/test';

/**
 * How far (px) the furthest figure of the candidate cards (出場差・平均, and 推定勝率・期待勝数
 * when shown) reaches past its card's inner right edge. ≤ 0.5 means every figure is inside.
 */
export function candidateStatOverflow(page: Page): Promise<number> {
  return page.locator('.candidate-tab').evaluateAll((cards) =>
    Math.max(
      ...cards.flatMap((card) => {
        const box = card.getBoundingClientRect();
        const style = getComputedStyle(card);
        const inner = box.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight);
        return Array.from(card.querySelectorAll('dt, dd')).map((cell) => cell.getBoundingClientRect().right - inner);
      }),
    ),
  );
}
