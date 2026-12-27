// How much to ask of each session. The race pays by place, so the daily goal is the one that maximises
// expected prize money: the chance of meeting it every day, times what the resulting score is likely to win.

export const GAMMA = 10;
export const SESSIONS = 5;
const PERIODS = 252;

// Share of 722 past sessions in which the ladder met a daily goal (node backtest.mjs prints this table).
export const REACH = [
  [0, 1], [0.02, 0.931], [0.05, 0.895], [0.08, 0.868], [0.12, 0.828], [0.16, 0.784], [0.20, 0.755], [0.30, 0.663],
];

// Scores expected to hold each paid place at the finish, from the finished and running sister races.
const FINISH = [
  { place: 1, prize: 40, score: 26 },
  { place: 2, prize: 15, score: 19 },
  { place: 3, prize: 10, score: 15 },
  { place: 10, prize: 2, score: 8 },
  { place: 25, prize: 1.4, score: 4.5 },
];
const FINISH_SPREAD = 0.35;

// Expected prize is nearly flat from 10% to 16% a day; past that the extra score costs too many weeks.
const GOAL_CAP = 0.1601;

export function reachChance(goal) {
  if (goal <= 0) return 1;
  const i = REACH.findIndex(([w]) => w >= goal);
  if (i < 0) return REACH.at(-1)[1];
  const [[w0, p0], [w1, p1]] = [REACH[i - 1], REACH[i]];
  return p0 + ((p1 - p0) * (goal - w0)) / (w1 - w0);
}

const penalty = (ret, rf = 0) => ((1 + ret) / (1 + rf)) ** (1 - GAMMA);

/** The race score for a list of daily returns. */
export function mppm(returns, rf = 0) {
  const mean = returns.reduce((sum, r) => sum + penalty(r, rf), 0) / returns.length;
  return (PERIODS / (1 - GAMMA)) * Math.log(mean);
}

function logistic(x) {
  return 1 / (1 + Math.exp(-x));
}

/** Finishing scores by place: the prior early in the week, the live board as sessions complete. */
export function finishLine(board, sessionsDone) {
  const live = Math.min(1, sessionsDone / SESSIONS);
  return FINISH.map((f) => {
    const seen = board[f.place - 1];
    return seen > 0 && live > 0 ? { ...f, score: f.score ** (1 - live) * seen ** live } : f;
  });
}

/** Expected prize for a final score, with each finishing line known only to within FINISH_SPREAD (log). */
export function expectedPrize(score, line) {
  if (score <= 0) return 0;
  return line.reduce((sum, f, i) => {
    const step = f.prize - (line[i + 1]?.prize ?? 0);
    return sum + step * logistic((Math.log(score / f.score) / FINISH_SPREAD) * 1.7);
  }, 0);
}

/**
 * Today's goal as a return, given the returns already booked and the sessions left (today included).
 * Sessions beyond the ones worth trading are left flat, so a strong week can stop early.
 */
export function chooseGoal({ returns, sessionsLeft, board = [] }) {
  const line = finishLine(board, returns.length);
  let best = { goal: 0, value: expectedPrize(mppm([...returns, ...Array(sessionsLeft).fill(0)]), line), chance: 1, active: 0 };
  for (let active = 1; active <= sessionsLeft; active += 1) {
    for (let goal = 0.02; goal <= GOAL_CAP; goal += 0.005) {
      const week = [...returns, ...Array(active).fill(goal), ...Array(sessionsLeft - active).fill(0)];
      const chance = reachChance(goal) ** active;
      const value = chance * expectedPrize(mppm(week), line);
      if (value > best.value) best = { goal: Number(goal.toFixed(3)), value, chance, active, score: mppm(week) };
    }
  }
  return best;
}
