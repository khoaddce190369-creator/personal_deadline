const db = require('../db/database');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');
const { parseSignedAmount } = require('../utils/parser');

dayjs.extend(utc);
dayjs.extend(timezone);

const STANDARD_FUNDS = {
  FOOD: 'Ăn uống',
  MISC: 'Lặt vặt',
  DEBT: 'Trả nợ',
  SAVINGS: 'Tiết kiệm',
  // Alias giữ tương thích
  SPENDING: 'Ăn uống',
  EXTRA: 'Lặt vặt'
};

const WEEKLY_ALLOWANCES = {
  [STANDARD_FUNDS.FOOD]: 350000, // 350k / tuần (ăn uống)
  [STANDARD_FUNDS.MISC]: 150000  // 150k / tuần (giặt đồ, đổ xăng, mua lặt vặt)
};

const MONTHLY_TARGETS = {
  [STANDARD_FUNDS.DEBT]: 3000000,   // 3tr / tháng cần trả
  [STANDARD_FUNDS.SAVINGS]: 550000  // 550k / tháng cần fill
};

const DEFAULT_WEEKLY_BUDGET = WEEKLY_ALLOWANCES[STANDARD_FUNDS.FOOD] + WEEKLY_ALLOWANCES[STANDARD_FUNDS.MISC]; // 500k

// Chuẩn hóa tên quỹ (hỗ trợ cả tên cũ)
function normalizeFundName(name, fallbackType = 'expense') {
  if (name === 'Ăn uống' || name === 'Tiêu dùng') return STANDARD_FUNDS.FOOD;
  if (name === 'Lặt vặt' || name === 'Phát sinh') return STANDARD_FUNDS.MISC;
  if (name === 'Trả nợ') return STANDARD_FUNDS.DEBT;
  if (name === 'Tiết kiệm') return STANDARD_FUNDS.SAVINGS;
  return fallbackType === 'income' ? STANDARD_FUNDS.SAVINGS : STANDARD_FUNDS.FOOD;
}

// Lấy thông tin tuần (Thứ Hai 00:00:00 -> Chủ Nhật 23:59:59.999 theo múi giờ VN)
// offset = 0: tuần này; offset = -1: tuần trước (đã hoàn thành)
function getCurrentWeekRange(offset = 0) {
  const now = dayjs().tz('Asia/Ho_Chi_Minh');
  const target = now.add(offset * 7, 'day');
  const dayOfWeek = target.day(); // 0 is Sunday, 1 is Monday...
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const startOfWeek = target.add(diffToMonday, 'day').startOf('day');
  const endOfWeek = startOfWeek.add(6, 'day').endOf('day');

  const weekNumber = Math.ceil((((startOfWeek - new Date(startOfWeek.year(), 0, 1)) / 86400000) + 1) / 7);
  const weekKey = `${startOfWeek.year()}-W${String(weekNumber).padStart(2, '0')}`;

  return {
    startOfWeek: startOfWeek.valueOf(),
    endOfWeek: endOfWeek.valueOf(),
    weekKey,
    startDateStr: startOfWeek.format('DD/MM/YYYY'),
    endDateStr: endOfWeek.format('DD/MM/YYYY'),
    label: `${startOfWeek.format('DD/MM')} - ${endOfWeek.format('DD/MM/YYYY')}`
  };
}

// Lấy key tháng hiện tại (vd: 2026-12)
function getCurrentMonthKey() {
  return dayjs().tz('Asia/Ho_Chi_Minh').format('YYYY-MM');
}

// Chuyển đổi chuỗi số tiền (50k, 1.5tr, 2m, 50000, 50.000)
function parseAmount(amountStr) {
  if (typeof amountStr === 'number') return Math.abs(amountStr);
  if (!amountStr) return 0;

  let str = amountStr.toString().trim().toLowerCase();
  str = str.replace(/[+-\s₫đvnd]/g, '');

  let multiplier = 1;
  if (str.endsWith('k')) {
    multiplier = 1000;
    str = str.slice(0, -1);
  } else if (str.endsWith('tr') || str.endsWith('trieu') || str.endsWith('triệu')) {
    multiplier = 1000000;
    str = str.replace(/(tr|trieu|triệu)$/, '');
  } else if (str.endsWith('m')) {
    multiplier = 1000000;
    str = str.slice(0, -1);
  } else if (str.endsWith('b') || str.endsWith('ty') || str.endsWith('tỷ')) {
    multiplier = 1000000000;
    str = str.replace(/(b|ty|tỷ)$/, '');
  }

  if (str.includes(',') && !str.includes('.')) {
    str = str.replace(',', '.');
  } else if ((str.match(/\./g) || []).length > 1 || (str.includes('.') && str.indexOf('.') === str.length - 4)) {
    str = str.replace(/\./g, '');
  }

  const num = parseFloat(str);
  return isNaN(num) ? 0 : Math.round(num * multiplier);
}

// Định dạng tiền tệ VNĐ
function formatMoney(amount) {
  const num = Number(amount) || 0;
  const sign = num < 0 ? '-' : '';
  return sign + Math.abs(num).toLocaleString('vi-VN') + ' đ';
}

// Bộ nhớ đệm trạng thái khởi tạo
const userInitializedMap = new Map();

function invalidateUserInitCache(chatId) {
  if (chatId) {
    userInitializedMap.delete(chatId.toString());
  } else {
    userInitializedMap.clear();
  }
}

/**
 * Đảm bảo user có đủ 4 hủ chuẩn (Ăn uống, Lặt vặt, Trả nợ, Tiết kiệm)
 * Đồng thời migrate tên hủ cũ ('Tiêu dùng' -> 'Ăn uống', 'Phát sinh' -> 'Lặt vặt', nợ âm -> nợ dương).
 * Không tự động reset tuần/tháng để người dùng chủ động bấm Reset.
 */
async function ensureUserFundsAndRollover(chatId) {
  const { weekKey } = getCurrentWeekRange();
  const monthKey = getCurrentMonthKey();
  const cacheKey = chatId.toString();

  const cached = userInitializedMap.get(cacheKey);
  if (
    cached &&
    cached.weekKey === weekKey &&
    cached.monthKey === monthKey &&
    cached.schemaVersion === 2 &&
    Date.now() - cached.timestamp < 10 * 60 * 1000
  ) {
    return { rolledOverWeek: false, rolledOverMonth: false };
  }

  const allFundsRes = await db.execute({
    sql: `SELECT * FROM funds WHERE chat_id = ?`,
    args: [chatId]
  });

  const existingMap = new Map();
  for (const row of allFundsRes.rows) {
    existingMap.set(row.name, row);
  }

  // Migrate 'Tiêu dùng' -> 'Ăn uống'
  if (existingMap.has('Tiêu dùng') && !existingMap.has(STANDARD_FUNDS.FOOD)) {
    const oldRow = existingMap.get('Tiêu dùng');
    await db.execute({
      sql: `UPDATE funds SET name = ? WHERE id = ? AND chat_id = ?`,
      args: [STANDARD_FUNDS.FOOD, oldRow.id, chatId]
    });
    existingMap.delete('Tiêu dùng');
    existingMap.set(STANDARD_FUNDS.FOOD, { ...oldRow, name: STANDARD_FUNDS.FOOD });
  }

  // Migrate 'Phát sinh' -> 'Lặt vặt'
  if (existingMap.has('Phát sinh') && !existingMap.has(STANDARD_FUNDS.MISC)) {
    const oldRow = existingMap.get('Phát sinh');
    await db.execute({
      sql: `UPDATE funds SET name = ? WHERE id = ? AND chat_id = ?`,
      args: [STANDARD_FUNDS.MISC, oldRow.id, chatId]
    });
    existingMap.delete('Phát sinh');
    existingMap.set(STANDARD_FUNDS.MISC, { ...oldRow, name: STANDARD_FUNDS.MISC });
  }

  // Migrate 'Trả nợ' từ số âm (mẫu cũ -700k) sang số dương (3tr mặc định nếu chưa trả)
  if (existingMap.has(STANDARD_FUNDS.DEBT)) {
    const debtRow = existingMap.get(STANDARD_FUNDS.DEBT);
    const debtBal = Number(debtRow.balance);
    if (debtBal < 0) {
      const migratedDebt = debtBal === -700000 ? MONTHLY_TARGETS[STANDARD_FUNDS.DEBT] : Math.abs(debtBal);
      await db.execute({
        sql: `UPDATE funds SET balance = ? WHERE id = ? AND chat_id = ?`,
        args: [migratedDebt, debtRow.id, chatId]
      });
      debtRow.balance = migratedDebt;
    }
  }

  // Xóa các quỹ dư thừa không thuộc 4 hủ chuẩn
  const validNames = new Set([
    STANDARD_FUNDS.FOOD,
    STANDARD_FUNDS.MISC,
    STANDARD_FUNDS.DEBT,
    STANDARD_FUNDS.SAVINGS
  ]);
  for (const row of allFundsRes.rows) {
    const currentName = row.name === 'Tiêu dùng' ? STANDARD_FUNDS.FOOD : (row.name === 'Phát sinh' ? STANDARD_FUNDS.MISC : row.name);
    if (!validNames.has(currentName)) {
      await db.execute({
        sql: `DELETE FROM funds WHERE id = ? AND chat_id = ?`,
        args: [row.id, chatId]
      });
    }
  }

  // Khởi tạo các hủ còn thiếu theo mức mặc định mới
  const defaults = [
    { name: STANDARD_FUNDS.FOOD, balance: WEEKLY_ALLOWANCES[STANDARD_FUNDS.FOOD] },
    { name: STANDARD_FUNDS.MISC, balance: WEEKLY_ALLOWANCES[STANDARD_FUNDS.MISC] },
    { name: STANDARD_FUNDS.DEBT, balance: MONTHLY_TARGETS[STANDARD_FUNDS.DEBT] },
    { name: STANDARD_FUNDS.SAVINGS, balance: 0 }
  ];

  for (const item of defaults) {
    if (!existingMap.has(item.name)) {
      await db.execute({
        sql: `INSERT INTO funds (chat_id, name, balance, created_at) VALUES (?, ?, ?, ?)`,
        args: [chatId, item.name, item.balance, Date.now()]
      });
    }
  }

  // Kiểm tra user_finance_state
  const stateRes = await db.execute({
    sql: `SELECT * FROM user_finance_state WHERE chat_id = ?`,
    args: [chatId]
  });

  if (stateRes.rows.length === 0) {
    await db.execute({
      sql: `INSERT INTO user_finance_state (chat_id, last_week_key, last_month_key, total_money, updated_at) VALUES (?, ?, ?, ?, ?)`,
      args: [chatId, weekKey, monthKey, 0, Date.now()]
    });
  } else {
    const userState = stateRes.rows[0];
    if (userState.total_money === null || userState.total_money === undefined) {
      await db.execute({
        sql: `UPDATE user_finance_state SET total_money = 0 WHERE chat_id = ?`,
        args: [chatId]
      });
    }
    if (userState.last_week_key !== weekKey || userState.last_month_key !== monthKey) {
      await db.execute({
        sql: `UPDATE user_finance_state SET last_week_key = ?, last_month_key = ?, updated_at = ? WHERE chat_id = ?`,
        args: [weekKey, monthKey, Date.now(), chatId]
      });
    }
  }

  userInitializedMap.set(cacheKey, { weekKey, monthKey, schemaVersion: 2, timestamp: Date.now() });
  return { rolledOverWeek: false, rolledOverMonth: false };
}

async function checkAllUsersWeeklyRollover() {
  // Đã tắt tự reset theo lịch; người dùng chủ động reset
}

// Lấy danh sách 4 hủ
async function getFunds(chatId) {
  await ensureUserFundsAndRollover(chatId);

  const res = await db.execute({
    sql: `SELECT * FROM funds WHERE chat_id = ? ORDER BY 
          CASE name 
            WHEN 'Ăn uống' THEN 1 
            WHEN 'Lặt vặt' THEN 2 
            WHEN 'Trả nợ' THEN 3 
            WHEN 'Tiết kiệm' THEN 4 
            ELSE 5 
          END ASC`,
    args: [chatId]
  });

  return res.rows;
}

/**
 * Quy tắc đồng nhất tác động lên Tổng tiền:
 * - Hủ Nợ giảm (trả nợ) -> Tổng tiền giảm
 * - Hủ Tiết kiệm tăng (nạp tiền) -> Tổng tiền tăng
 * - Hủ Ăn uống / Lặt vặt giảm (chi tiêu) -> Tổng tiền giảm
 * Mọi biến động số dư (fundDelta) đều tác động trực tiếp cùng chiều lên Tổng tiền.
 */
function calculateTotalMoneyImpact(_fundName, fundDelta) {
  return fundDelta;
}

// Lấy số tiền đã chi tuần hiện tại (không tự động reset theo lịch)
async function getWeeklySpent(chatId) {
  const { startOfWeek, weekKey } = getCurrentWeekRange();
  const budgetRes = await db.execute({
    sql: `SELECT amount, spent_override FROM weekly_budgets WHERE chat_id = ? AND (week_key = 'current' OR week_key = ? OR week_key = 'default')
          ORDER BY CASE WHEN week_key = 'current' THEN 1 WHEN week_key = ? THEN 2 ELSE 3 END ASC LIMIT 1`,
    args: [chatId, weekKey, weekKey]
  });
  const budgetRow = budgetRes.rows[0];
  if (budgetRow && budgetRow.spent_override !== null && budgetRow.spent_override !== undefined) {
    return Math.max(0, Number(budgetRow.spent_override));
  }

  const stateRes = await db.execute({
    sql: `SELECT last_progress_reset_at FROM user_finance_state WHERE chat_id = ?`,
    args: [chatId]
  });
  const resetAt = stateRes.rows[0] ? stateRes.rows[0].last_progress_reset_at : null;
  const filterFrom = resetAt ? Number(resetAt) : startOfWeek;

  const spentRes = await db.execute({
    sql: `SELECT 
            COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE -amount END), 0) as total_spent 
          FROM transactions 
          WHERE chat_id = ? 
            AND fund_name IN ('Ăn uống', 'Lặt vặt', 'Tiêu dùng', 'Phát sinh')
            AND created_at >= ?`,
    args: [chatId, filterFrom]
  });
  return Math.max(0, Number(spentRes.rows[0] ? spentRes.rows[0].total_spent : 0));
}

// Lưu số tiền đã chi tuần vào khóa cố định 'current'
async function saveWeeklySpentRecord(chatId, newSpent) {
  const spent = Math.max(0, Math.round(Number(newSpent) || 0));

  await db.execute({
    sql: `INSERT INTO weekly_budgets (chat_id, week_key, amount, spent_override, created_at)
          VALUES (?, 'current', ?, ?, ?)
          ON CONFLICT(chat_id, week_key) DO UPDATE SET spent_override = excluded.spent_override, created_at = excluded.created_at`,
    args: [chatId, DEFAULT_WEEKLY_BUDGET, spent, Date.now()]
  });
  return spent;
}

// Chỉnh sửa số dư của bất kỳ hủ nào trực tiếp trên Web (không ghi log vào transactions)
async function updateFundBalance(chatId, fundIdentifier, newBalanceStr) {
  await ensureUserFundsAndRollover(chatId);

  const newBalance = parseSignedAmount(newBalanceStr);

  const fundRes = await db.execute({
    sql: `SELECT * FROM funds WHERE chat_id = ? AND (id = ? OR name = ?)`,
    args: [chatId, fundIdentifier, fundIdentifier]
  });

  if (fundRes.rows.length === 0) {
    throw new Error('Không tìm thấy hủ cần chỉnh sửa');
  }

  const fund = fundRes.rows[0];
  const oldBalance = Number(fund.balance);
  const delta = newBalance - oldBalance;

  await db.execute({
    sql: `UPDATE funds SET balance = ? WHERE id = ? AND chat_id = ?`,
    args: [newBalance, fund.id, chatId]
  });

  // Tác động lên Tổng tiền
  const totalImpact = calculateTotalMoneyImpact(fund.name, delta);
  if (totalImpact !== 0) {
    await db.execute({
      sql: `UPDATE user_finance_state SET total_money = COALESCE(total_money, 0) + ?, updated_at = ? WHERE chat_id = ?`,
      args: [totalImpact, Date.now(), chatId]
    });
  }

  // Hủ Ăn uống hoặc Lặt vặt thay đổi -> cập nhật tiến độ tuần tương ứng
  if (fund.name === STANDARD_FUNDS.FOOD || fund.name === STANDARD_FUNDS.MISC) {
    const currentSpent = await getWeeklySpent(chatId);
    const newSpent = Math.max(0, currentSpent - delta);
    await saveWeeklySpentRecord(chatId, newSpent);
  }

  const overview = await getOverview(chatId);
  return {
    success: true,
    fund: { ...fund, balance: newBalance },
    overview
  };
}

// Chỉnh sửa Tổng số tiền trực tiếp trên Web (không ghi log vào transactions)
async function updateTotalMoney(chatId, newAmountStr) {
  await ensureUserFundsAndRollover(chatId);

  const newAmount = parseSignedAmount(newAmountStr);

  await db.execute({
    sql: `UPDATE user_finance_state SET total_money = ?, updated_at = ? WHERE chat_id = ?`,
    args: [newAmount, Date.now(), chatId]
  });

  const overview = await getOverview(chatId);
  return {
    success: true,
    totalBalance: newAmount,
    overview
  };
}

// Cài đặt / Chỉnh sửa hạn mức chi tiêu tuần
async function setWeeklyBudget(chatId, amountStr) {
  await ensureUserFundsAndRollover(chatId);
  const amount = parseAmount(amountStr);
  if (amount <= 0) {
    throw new Error('Hạn mức tuần phải lớn hơn 0');
  }

  const { weekKey } = getCurrentWeekRange();

  await db.execute({
    sql: `INSERT INTO weekly_budgets (chat_id, week_key, amount, created_at)
          VALUES (?, 'current', ?, ?)
          ON CONFLICT(chat_id, week_key) DO UPDATE SET amount = excluded.amount, created_at = excluded.created_at`,
    args: [chatId, amount, Date.now()]
  });
  await db.execute({
    sql: `INSERT INTO weekly_budgets (chat_id, week_key, amount, created_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(chat_id, week_key) DO UPDATE SET amount = excluded.amount, created_at = excluded.created_at`,
    args: [chatId, weekKey, amount, Date.now()]
  });

  const overview = await getOverview(chatId);
  return {
    success: true,
    weeklyBudget: amount,
    overview
  };
}

// Điều chỉnh thanh tiến độ chi tiêu tuần (kéo thanh trượt) - đồng bộ hủ Ăn uống và Tổng tiền, không ghi log
async function setWeeklySpent(chatId, spentStr) {
  await ensureUserFundsAndRollover(chatId);
  const spent = parseAmount(spentStr);
  if (spent < 0) {
    throw new Error('Số tiền chi tiêu không hợp lệ');
  }

  const oldSpent = await getWeeklySpent(chatId);
  const diff = spent - oldSpent;

  await saveWeeklySpentRecord(chatId, spent);

  if (diff !== 0) {
    const foodRes = await db.execute({
      sql: `SELECT * FROM funds WHERE chat_id = ? AND name = ?`,
      args: [chatId, STANDARD_FUNDS.FOOD]
    });

    if (foodRes.rows.length > 0) {
      const foodFund = foodRes.rows[0];
      const newFundBal = Number(foodFund.balance) - diff;

      await db.execute({
        sql: `UPDATE funds SET balance = ? WHERE id = ? AND chat_id = ?`,
        args: [newFundBal, foodFund.id, chatId]
      });

      await db.execute({
        sql: `UPDATE user_finance_state SET total_money = COALESCE(total_money, 0) - ?, updated_at = ? WHERE chat_id = ?`,
        args: [diff, Date.now(), chatId]
      });
    }
  }

  const overview = await getOverview(chatId);
  return {
    success: true,
    spentThisWeek: spent,
    overview
  };
}

// Reset tuần thủ công: đặt tiến độ về 0 và khôi phục Ăn uống (350k) + Lặt vặt (150k), KHÔNG đổi Tổng tiền
async function resetWeeklyProgress(chatId) {
  await ensureUserFundsAndRollover(chatId);
  const now = Date.now();

  await db.batch([
    {
      sql: `INSERT INTO weekly_budgets (chat_id, week_key, amount, spent_override, created_at)
            VALUES (?, 'current', ?, 0, ?)
            ON CONFLICT(chat_id, week_key) DO UPDATE SET spent_override = 0, amount = excluded.amount, created_at = excluded.created_at`,
      args: [chatId, DEFAULT_WEEKLY_BUDGET, now]
    },
    {
      sql: `UPDATE funds SET balance = ? WHERE chat_id = ? AND name = ?`,
      args: [WEEKLY_ALLOWANCES[STANDARD_FUNDS.FOOD], chatId, STANDARD_FUNDS.FOOD]
    },
    {
      sql: `UPDATE funds SET balance = ? WHERE chat_id = ? AND name = ?`,
      args: [WEEKLY_ALLOWANCES[STANDARD_FUNDS.MISC], chatId, STANDARD_FUNDS.MISC]
    },
    {
      sql: `UPDATE user_finance_state SET last_progress_reset_at = ?, updated_at = ? WHERE chat_id = ?`,
      args: [now, now, chatId]
    }
  ]);

  const overview = await getOverview(chatId);
  return {
    success: true,
    spentThisWeek: 0,
    overview
  };
}

// Reset tháng thủ công: đặt Hủ Nợ về 3.000.000 đ và Tiết kiệm về 0 đ (mục tiêu 550k), KHÔNG đổi Tổng tiền
async function resetMonthlyFunds(chatId) {
  await ensureUserFundsAndRollover(chatId);
  const now = Date.now();

  await db.batch([
    {
      sql: `UPDATE funds SET balance = ? WHERE chat_id = ? AND name = ?`,
      args: [MONTHLY_TARGETS[STANDARD_FUNDS.DEBT], chatId, STANDARD_FUNDS.DEBT]
    },
    {
      sql: `UPDATE funds SET balance = 0 WHERE chat_id = ? AND name = ?`,
      args: [chatId, STANDARD_FUNDS.SAVINGS]
    },
    {
      sql: `UPDATE user_finance_state SET last_monthly_reset_at = ?, updated_at = ? WHERE chat_id = ?`,
      args: [now, now, chatId]
    }
  ]);

  const overview = await getOverview(chatId);
  return {
    success: true,
    overview
  };
}

// Lấy báo cáo tổng kết tuần (chu kỳ Thứ Hai -> Chủ Nhật)
async function getWeeklyReport(chatId, weekOffset = 0) {
  await ensureUserFundsAndRollover(chatId);
  const weekRange = getCurrentWeekRange(weekOffset);
  const { startOfWeek, endOfWeek, label, startDateStr, endDateStr, weekKey } = weekRange;

  const res = await db.execute({
    sql: `SELECT 
            fund_name,
            type,
            COALESCE(SUM(amount), 0) as total_amount,
            COUNT(*) as count
          FROM transactions
          WHERE chat_id = ?
            AND created_at >= ? AND created_at <= ?
          GROUP BY fund_name, type`,
    args: [chatId, startOfWeek, endOfWeek]
  });

  let foodSpent = 0;
  let miscSpent = 0;
  let savingsIncome = 0;
  let debtPaid = 0;

  for (const row of res.rows) {
    const amt = Number(row.total_amount) || 0;
    if (row.fund_name === STANDARD_FUNDS.FOOD || row.fund_name === 'Tiêu dùng') {
      if (row.type === 'expense') foodSpent += amt;
      else foodSpent -= amt;
    } else if (row.fund_name === STANDARD_FUNDS.MISC || row.fund_name === 'Phát sinh') {
      if (row.type === 'expense') miscSpent += amt;
      else miscSpent -= amt;
    } else if (row.fund_name === STANDARD_FUNDS.SAVINGS) {
      if (row.type === 'income') savingsIncome += amt;
      else savingsIncome -= amt;
    } else if (row.fund_name === STANDARD_FUNDS.DEBT) {
      // Trả nợ ghi dạng expense (giảm hủ nợ & giảm tổng tiền)
      if (row.type === 'expense') debtPaid += amt;
      else debtPaid -= amt;
    }
  }

  foodSpent = Math.max(0, foodSpent);
  miscSpent = Math.max(0, miscSpent);
  const totalSpent = foodSpent + miscSpent;
  savingsIncome = Math.max(0, savingsIncome);
  debtPaid = Math.max(0, debtPaid);

  const txRes = await db.execute({
    sql: `SELECT * FROM transactions 
          WHERE chat_id = ? AND created_at >= ? AND created_at <= ?
          ORDER BY created_at DESC LIMIT 50`,
    args: [chatId, startOfWeek, endOfWeek]
  });

  return {
    weekRange,
    weekOffset,
    label,
    startDateStr,
    endDateStr,
    weekKey,
    foodSpent,
    miscSpent,
    spendingSpent: foodSpent,
    extraSpent: miscSpent,
    totalSpent,
    savingsIncome,
    debtPaid,
    transactions: txRes.rows
  };
}

// Thêm một giao dịch (Từ Web App hoặc Telegram - đều ghi log)
async function addTransaction(chatId, { type, amount, description, fundName, transactionTime }) {
  await ensureUserFundsAndRollover(chatId);

  const transType = (type === 'income' || type === '+') ? 'income' : 'expense';
  const parsedAmt = parseAmount(amount);
  const time = transactionTime ? Number(transactionTime) : Date.now();

  if (parsedAmt <= 0) {
    throw new Error('Số tiền phải lớn hơn 0');
  }

  const targetFundName = normalizeFundName(fundName, transType);
  const defaultDesc =
    targetFundName === STANDARD_FUNDS.DEBT && transType === 'expense'
      ? 'Trả nợ'
      : (transType === 'income' ? 'Nạp ' : 'Chi ') + targetFundName;
  const desc = (description || defaultDesc).trim();

  // Đọc spent hiện tại TRƯỚC khi insert transaction để tránh cộng dồn 2 lần khi chưa có spent_override
  let prevWeeklySpent = null;
  if (targetFundName === STANDARD_FUNDS.FOOD || targetFundName === STANDARD_FUNDS.MISC) {
    prevWeeklySpent = await getWeeklySpent(chatId);
  }

  // Ghi log giao dịch vào bảng transactions
  const insertRes = await db.execute({
    sql: `INSERT INTO transactions (chat_id, type, amount, description, fund_name, created_at) 
          VALUES (?, ?, ?, ?, ?, ?)`,
    args: [chatId, transType, parsedAmt, desc, targetFundName, time]
  });

  // Cập nhật số dư của Hủ
  const balanceDelta = transType === 'income' ? parsedAmt : -parsedAmt;
  await db.execute({
    sql: `UPDATE funds SET balance = balance + ? WHERE chat_id = ? AND name = ?`,
    args: [balanceDelta, chatId, targetFundName]
  });

  // Mọi thay đổi đều tác động trực tiếp lên Tổng tiền
  const totalImpact = calculateTotalMoneyImpact(targetFundName, balanceDelta);
  if (totalImpact !== 0) {
    await db.execute({
      sql: `UPDATE user_finance_state SET total_money = COALESCE(total_money, 0) + ?, updated_at = ? WHERE chat_id = ?`,
      args: [totalImpact, Date.now(), chatId]
    });
  }

  const updatedFundRes = await db.execute({
    sql: `SELECT balance FROM funds WHERE chat_id = ? AND name = ?`,
    args: [chatId, targetFundName]
  });
  const newFundBalance = updatedFundRes.rows[0] ? Number(updatedFundRes.rows[0].balance) : 0;

  // Cập nhật tiến độ tuần nếu chi/thu ở hủ Ăn uống hoặc Lặt vặt
  if (prevWeeklySpent !== null) {
    const newSpent = transType === 'expense'
      ? prevWeeklySpent + parsedAmt
      : Math.max(0, prevWeeklySpent - parsedAmt);
    await saveWeeklySpentRecord(chatId, newSpent);
  }

  const overview = await getOverview(chatId);

  return {
    id: insertRes.lastInsertRowid,
    chat_id: chatId,
    type: transType,
    amount: parsedAmt,
    description: desc,
    fund_name: targetFundName,
    created_at: time,
    fund_balance: newFundBalance,
    total_balance: overview.totalBalance,
    remaining_week: overview.remainingWeek
  };
}

// Xóa giao dịch (hoàn lại số dư hủ và tổng tiền)
async function deleteTransaction(chatId, transactionId) {
  const transRes = await db.execute({
    sql: `SELECT * FROM transactions WHERE id = ? AND chat_id = ?`,
    args: [transactionId, chatId]
  });

  if (transRes.rows.length === 0) {
    throw new Error('Giao dịch không tồn tại hoặc không thuộc về bạn');
  }

  const tx = transRes.rows[0];
  const canonicalFund = normalizeFundName(tx.fund_name, tx.type);

  // Đọc spent trước khi xóa để tránh lệch khi chưa có spent_override
  let prevWeeklySpent = null;
  if (canonicalFund === STANDARD_FUNDS.FOOD || canonicalFund === STANDARD_FUNDS.MISC) {
    prevWeeklySpent = await getWeeklySpent(chatId);
  }

  const refundDelta = tx.type === 'expense' ? tx.amount : -tx.amount;
  await db.execute({
    sql: `UPDATE funds SET balance = balance + ? WHERE chat_id = ? AND name = ?`,
    args: [refundDelta, chatId, canonicalFund]
  });

  const totalImpact = calculateTotalMoneyImpact(canonicalFund, refundDelta);
  if (totalImpact !== 0) {
    await db.execute({
      sql: `UPDATE user_finance_state SET total_money = COALESCE(total_money, 0) + ?, updated_at = ? WHERE chat_id = ?`,
      args: [totalImpact, Date.now(), chatId]
    });
  }

  if (prevWeeklySpent !== null) {
    const newSpent = tx.type === 'expense'
      ? Math.max(0, prevWeeklySpent - tx.amount)
      : prevWeeklySpent + tx.amount;
    await saveWeeklySpentRecord(chatId, newSpent);
  }

  await db.execute({
    sql: `DELETE FROM transactions WHERE id = ? AND chat_id = ?`,
    args: [transactionId, chatId]
  });

  return { success: true };
}

// Lấy danh sách giao dịch
async function getTransactions(chatId, options = {}) {
  const limit = options.limit || 50;
  let sql = `SELECT * FROM transactions WHERE chat_id = ?`;
  const args = [chatId];

  if (options.fund) {
    sql += ` AND fund_name = ?`;
    args.push(options.fund);
  }
  if (options.type) {
    sql += ` AND type = ?`;
    args.push(options.type);
  }
  if (options.weekOnly) {
    const { startOfWeek, endOfWeek } = getCurrentWeekRange();
    sql += ` AND created_at >= ? AND created_at <= ?`;
    args.push(startOfWeek, endOfWeek);
  }

  sql += ` ORDER BY created_at DESC LIMIT ?`;
  args.push(limit);

  const res = await db.execute({ sql, args });
  return res.rows;
}

// Lấy tổng quan tài chính cho user (1 batch duy nhất)
async function getOverview(chatId) {
  await ensureUserFundsAndRollover(chatId);

  const weekInfo = getCurrentWeekRange();
  const { startOfWeek, weekKey } = weekInfo;

  const batchRes = await db.batch([
    {
      sql: `SELECT * FROM funds WHERE chat_id = ? ORDER BY 
            CASE name 
              WHEN 'Ăn uống' THEN 1 
              WHEN 'Lặt vặt' THEN 2 
              WHEN 'Trả nợ' THEN 3 
              WHEN 'Tiết kiệm' THEN 4 
              ELSE 5 
            END ASC`,
      args: [chatId]
    },
    {
      sql: `SELECT total_money, last_progress_reset_at, last_monthly_reset_at FROM user_finance_state WHERE chat_id = ?`,
      args: [chatId]
    },
    {
      sql: `SELECT amount, spent_override FROM weekly_budgets WHERE chat_id = ? AND (week_key = 'current' OR week_key = ? OR week_key = 'default')
            ORDER BY CASE WHEN week_key = 'current' THEN 1 WHEN week_key = ? THEN 2 ELSE 3 END ASC LIMIT 1`,
      args: [chatId, weekKey, weekKey]
    },
    {
      sql: `SELECT 
              COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE -amount END), 0) as total_spent 
            FROM transactions 
            WHERE chat_id = ? 
              AND fund_name IN ('Ăn uống', 'Lặt vặt', 'Tiêu dùng', 'Phát sinh')
              AND created_at >= ?`,
      args: [chatId, startOfWeek]
    },
    {
      sql: `SELECT * FROM transactions WHERE chat_id = ? ORDER BY created_at DESC LIMIT 30`,
      args: [chatId]
    }
  ]);

  const funds = batchRes[0].rows;
  const userState = batchRes[1].rows[0];
  const totalBalance = userState ? Number(userState.total_money || 0) : 0;
  const budgetRow = batchRes[2].rows[0];
  const weeklyBudget = (budgetRow && budgetRow.amount) ? Number(budgetRow.amount) : DEFAULT_WEEKLY_BUDGET;

  let spentThisWeek = 0;
  if (budgetRow && budgetRow.spent_override !== null && budgetRow.spent_override !== undefined) {
    spentThisWeek = Math.max(0, Number(budgetRow.spent_override));
  } else {
    spentThisWeek = Math.max(0, Number(batchRes[3].rows[0] ? batchRes[3].rows[0].total_spent : 0));
  }

  const remainingWeek = weeklyBudget - spentThisWeek;
  const recentTransactions = batchRes[4].rows;

  const foodFund = funds.find(f => f.name === STANDARD_FUNDS.FOOD);
  const miscFund = funds.find(f => f.name === STANDARD_FUNDS.MISC);
  const debtFund = funds.find(f => f.name === STANDARD_FUNDS.DEBT);
  const savingsFund = funds.find(f => f.name === STANDARD_FUNDS.SAVINGS);

  const foodBalance = foodFund ? Number(foodFund.balance) : 0;
  const miscBalance = miscFund ? Number(miscFund.balance) : 0;
  const debtBalance = debtFund ? Number(debtFund.balance) : 0;
  const savingsBalance = savingsFund ? Number(savingsFund.balance) : 0;

  return {
    totalBalance,
    weeklyBudget,
    spentThisWeek,
    remainingWeek,
    foodBalance,
    miscBalance,
    spendingBalance: foodBalance,
    extraBalance: miscBalance,
    debtBalance,
    debtTarget: MONTHLY_TARGETS[STANDARD_FUNDS.DEBT],
    debtPaidThisMonth: Math.max(0, MONTHLY_TARGETS[STANDARD_FUNDS.DEBT] - debtBalance),
    savingsBalance,
    savingsTarget: MONTHLY_TARGETS[STANDARD_FUNDS.SAVINGS],
    funds,
    recentTransactions,
    weekInfo,
    lastProgressResetAt: userState ? userState.last_progress_reset_at : null,
    lastMonthlyResetAt: userState ? userState.last_monthly_reset_at : null
  };
}

module.exports = {
  STANDARD_FUNDS,
  WEEKLY_ALLOWANCES,
  MONTHLY_TARGETS,
  DEFAULT_WEEKLY_BUDGET,
  normalizeFundName,
  getCurrentWeekRange,
  getCurrentMonthKey,
  parseAmount,
  formatMoney,
  calculateTotalMoneyImpact,
  ensureUserFundsAndRollover,
  checkAllUsersWeeklyRollover,
  getFunds,
  updateFundBalance,
  updateTotalMoney,
  setWeeklyBudget,
  setWeeklySpent,
  resetWeeklyProgress,
  resetMonthlyFunds,
  getWeeklyReport,
  addTransaction,
  deleteTransaction,
  getTransactions,
  getOverview
};
