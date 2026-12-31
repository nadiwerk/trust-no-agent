export function money(amount, currency = 'USD') {
  return `${amount.toFixed(2)} ${currency}`;
}
