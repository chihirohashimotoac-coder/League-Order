/**
 * 全データ削除の後に、削除前から動いていた処理がキャッシュを書き戻さないための印。
 *
 * 端末 (localStorage) に今の印を置き、各タブは開いたときの印を覚えておく。全データ削除は、何かを消すより先に
 * 印を新しくする。覚えている印と違えば、そのタブ・その処理のキャッシュの書き込みは捨てる (再び取得できる
 * データなので、捨ててよい)。運営データのほうは `Repository` の世代が、同じトランザクションの中で断る。
 *
 * shortcut: localStorage を使えない環境では常に有効とみなす。その環境は IndexedDB も使えないことがほとんどで、
 * 使えるのに書き戻しが起きるブラウザが見つかったら、印を各キャッシュの DB に置く。
 */
export const DEVICE_TICKET_KEY = 'darts-league-order:device-ticket';

function read(): string | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(DEVICE_TICKET_KEY);
  } catch {
    return null;
  }
}

let held = read();

/** このタブの印。書き込みを始めるときに控え、書く直前に `ticketValid` で確かめる。 */
export const deviceTicket = (): string | null => held;

export const ticketValid = (ticket: string | null = held): boolean => ticket === read();

/** 印を新しくする: これより前から動いている処理は、どのタブでも書き込めない。保存できなければ例外。 */
export function renewDeviceTicket(): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(DEVICE_TICKET_KEY, crypto.randomUUID());
}

/** 削除・読み込み直しが終わったこのタブで、これから始める処理の書き込みを受け付ける。 */
export function adoptDeviceTicket(): void {
  held = read();
}
