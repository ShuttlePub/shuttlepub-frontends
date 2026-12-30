// 1 時間の送信上限の時刻の表示 (ブラウザーのローカル時刻)。
const pad = (n) => String(n).padStart(2, "0");

export const parseIsoMs = (iso) => {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
};

export const hourMinute = (ms) => {
  const at = new Date(ms);
  return `${pad(at.getHours())}:${pad(at.getMinutes())}`;
};
