/** Real output of our own solver on the demo app with the default launch day. test/facts.test.ts recomputes all of it. */
/** One bit per fix, in the order the solver tries them: 1 = the app survived. Four fixes per hex digit. */
export const TRIED = [...'0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000007bdef7bdef7bdef7bdef7bdef7bdef7bdff7bffffffff7bdffffffffffff7bdef7bdef7bdef7bdef7bdef7bdef7bdff7bffffffff7bdffffffffffff'].map((h) => parseInt(h, 16).toString(2).padStart(4, '0')).join('');
/** The best 12 fixes on the first crowd, then replayed against 20 other random crowds. */
export const FINALISTS: { i: number; what: string; lived: string }[] = [
  { i: 680, what: 'Circuit breaker, 1 library retry', lived: '01001100110010000001' },
  { i: 920, what: 'Same, 5 s wait for a seat', lived: '01001100110010000001' },
  { i: 685, what: 'Same as first, 30 s timeout', lived: '11110001111111100101' },
  { i: 925, what: 'Same, 5 s wait for a seat', lived: '11110001111111100101' },
  { i: 501, what: '80 AI calls at once, 1 library retry', lived: '11111111111111111111' },
  { i: 541, what: '80 AI calls, no retries of its own', lived: '11111111111111111111' },
  { i: 521, what: '80 AI calls, no library retries', lived: '11111111111111111111' },
  { i: 506, what: '80 AI calls, 30 s timeout', lived: '11111111111111111111' },
  { i: 546, what: '80 AI calls, 30 s, library retries', lived: '11111111111111111111' },
  { i: 621, what: '80 AI calls, circuit breaker', lived: '11111111111111111111' },
  { i: 741, what: '80 AI calls, 5 s wait for a seat', lived: '11111111111111111111' },
  { i: 661, what: '80 AI calls, breaker, library retries', lived: '11111111111111111111' },
];
export const WINNER = 501;
