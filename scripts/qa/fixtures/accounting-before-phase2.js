async function pnlReport(env, request, user) {
  const { from, to, range } = periodParams(request);
  const demoMode = await getDemoMode(env, request);
  const payments = await listBy(env, request, "SELECT * FROM payments WHERE voided_at IS NULL AND received_at >= ? AND received_at <= ?", [from, to]);
  const expenses = await listBy(env, request, "SELECT * FROM expenses WHERE voided_at IS NULL AND date >= ? AND date <= ?", [from, to]);
  const payroll = await listBy(env, request, `SELECT p.end_date AS date, p.is_sample, SUM(l.gross) AS amount
    FROM payroll_periods p JOIN payroll_lines l ON l.period_id = p.id
    WHERE p.status = 'paid' AND p.end_date >= ? AND p.end_date <= ?
    GROUP BY p.id, p.end_date, p.is_sample`, [from, to]);
  const payrollRows = payroll.map((row) => ({ ...row, category: "payroll", amount: row.amount || 0 }));
  const allExpenses = expenses.concat(payrollRows);
  const split = (rows, isSample) => rows.filter((row) => Boolean(row.is_sample) === isSample);
  const incomeOf = (rows) => rows.reduce((s, r) => s + (r.kind === "refund" ? -r.amount : r.amount || 0), 0);
  const expOf = (rows) => rows.reduce((s, r) => s + (r.amount || 0), 0);
  const visibleExp = demoMode ? allExpenses : allExpenses.filter((r) => !r.is_sample);
  const byCat = {};
  for (const row of visibleExp) {
    const cat = row.category || "other";
    byCat[cat] = (byCat[cat] || 0) + (row.amount || 0);
  }
  const realIncome = incomeOf(split(payments, false));
  const realExpense = expOf(split(allExpenses, false));
  const sampleIncome = incomeOf(split(payments, true));
  const sampleExpense = expOf(split(allExpenses, true));
  const income = demoMode ? realIncome + sampleIncome : realIncome;
  const expense = demoMode ? realExpense + sampleExpense : realExpense;
  return json({
    from, to, range, demoMode,
    income,
    expenses: expense,
    net: income - expense,
    byCategory: Object.keys(byCat).sort().map((k) => ({ category: k, amount: byCat[k] })),
    sample: { income: sampleIncome, expenses: sampleExpense }
  }, 200, request);
}

async function cashflowReport(env, request, user) {
  const { from, to, range } = periodParams(request);
  const demoMode = await getDemoMode(env, request);
  const payments = await listBy(env, request, "SELECT * FROM payments WHERE voided_at IS NULL AND received_at >= ? AND received_at <= ?", [from, to]);
  const expenses = await listBy(env, request, "SELECT * FROM expenses WHERE voided_at IS NULL AND date >= ? AND date <= ?", [from, to]);
  const petty = await listBy(env, request, "SELECT * FROM petty_cash WHERE date >= ? AND date <= ?", [from, to]);
  const payroll = await listBy(env, request, `SELECT p.end_date AS date, p.is_sample, SUM(l.gross) AS amount
    FROM payroll_periods p JOIN payroll_lines l ON l.period_id = p.id
    WHERE p.status = 'paid' AND p.end_date >= ? AND p.end_date <= ?
    GROUP BY p.id, p.end_date, p.is_sample`, [from, to]);
  const days = {};
  const add = (date, field, amount, isSample) => {
    const key = String(date).slice(0, 10);
    if (!days[key]) days[key] = { date: key, in: 0, out: 0, sampleIn: 0, sampleOut: 0 };
    if (isSample) days[key][field === "in" ? "sampleIn" : "sampleOut"] += amount;
    else days[key][field] += amount;
  };
  for (const p of payments) add(p.received_at, p.kind === "refund" ? "out" : "in", p.amount || 0, p.is_sample);
  for (const e of expenses) add(e.date, "out", e.amount || 0, e.is_sample);
  for (const p of petty) add(p.date, p.kind === "in" ? "in" : "out", p.amount || 0, p.is_sample);
  for (const p of payroll) add(p.date, "out", p.amount || 0, p.is_sample);
  const rows = Object.values(days).sort((a, b) => a.date.localeCompare(b.date));
  let balance = 0;
  const series = rows.map((row) => {
    const incoming = row.in + (demoMode ? row.sampleIn : 0);
    const outgoing = row.out + (demoMode ? row.sampleOut : 0);
    balance += (incoming - outgoing);
    return { ...row, in: incoming, out: outgoing, net: incoming - outgoing, running: balance };
  });
  return json({ from, to, range, demoMode, days: series, totals: { in: series.reduce((s, r) => s + r.in, 0), out: series.reduce((s, r) => s + r.out, 0), net: balance } }, 200, request);
}

async function eventProfitList(env, request, user) {
  const url = new URL(request.url);
  const includeSample = url.searchParams.get("sample") === "1" || await getDemoMode(env, request);
  const sql = includeSample
    ? "SELECT * FROM v_event_balance ORDER BY date"
    : "SELECT * FROM v_event_balance WHERE IFNULL(is_sample,0)=0 ORDER BY date";
  const balances = await listBy(env, request, sql);
  const expenses = await listBy(env, request, "SELECT event_id, is_sample, SUM(amount) AS direct FROM expenses WHERE voided_at IS NULL AND event_id IS NOT NULL GROUP BY event_id, is_sample");
  const labor = await listBy(env, request, `SELECT s.event_id, s.is_sample, SUM(IFNULL(p.daily_rate, IFNULL(p.rate, 0))) AS labor
    FROM shifts s LEFT JOIN staff_profiles p ON p.user_id = s.staff_id WHERE s.event_id IS NOT NULL GROUP BY s.event_id, s.is_sample`);
  const expMap = Object.fromEntries(expenses.map((r) => [r.event_id, r.direct || 0]));
  const labMap = Object.fromEntries(labor.map((r) => [r.event_id, r.labor || 0]));
  const rows = balances.map((row) => {
    const direct = expMap[row.event_id] || 0;
    const laborCost = labMap[row.event_id] || 0;
    const contract = row.contract_total || 0;
    const collected = row.collected || 0;
    const margin = contract - direct - laborCost;
    return { ...row, direct, labor: laborCost, consumables: 0, margin, collected };
  });
  return json({ events: rows }, 200, request);
}

async function eventProfitOne(env, request, user, id) {
  const balance = await env.DB.prepare("SELECT * FROM v_event_balance WHERE event_id = ?").bind(id).first();
  if (!balance) return json({ error: "Event not found." }, 404, request);
  const expenseRows = await listBy(env, request, "SELECT * FROM expenses WHERE event_id = ? AND voided_at IS NULL ORDER BY date", [id]);
  const laborRows = await listBy(env, request, `SELECT SUM(IFNULL(p.daily_rate, IFNULL(p.rate, 0))) AS labor
    FROM shifts s LEFT JOIN staff_profiles p ON p.user_id = s.staff_id WHERE s.event_id = ?`, [id]);
  const direct = expenseRows.reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
  const laborCost = Number(laborRows[0] && laborRows[0].labor) || 0;
  const contract = Number(balance.contract_total) || 0;
  const event = {
    ...balance,
    direct,
    labor: laborCost,
    consumables: 0,
    margin: contract - direct - laborCost,
    collected: Number(balance.collected) || 0
  };
  return json({ event, expenses: expenseRows.map((row) => withPesos(row, ["amount"])) }, 200, request);
}

