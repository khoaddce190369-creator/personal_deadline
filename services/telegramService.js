const TelegramBot = require('node-telegram-bot-api');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');
const config = require('../config');
const db = require('../db/database');
const { parseMessage, parseFinanceMessage, formatTime, formatMoney, parseAmount } = require('../utils/parser');
const financeService = require('./financeService');

dayjs.extend(utc);
dayjs.extend(timezone);

const bot = new TelegramBot(config.botToken, { polling: true });
const pendingDeadlines = new Map();
const pendingFinances = new Map();

// Bộ nhớ đệm danh sách user hợp lệ để phản hồi tin nhắn tức thì (0ms)
const allowedUsersCache = new Set();
if (config.adminChatId) {
  allowedUsersCache.add(config.adminChatId.toString());
}

async function isUserAllowed(chatId) {
  if (allowedUsersCache.has(chatId)) return true;
  const userRes = await db.execute({ sql: `SELECT chat_id FROM allowed_users WHERE chat_id = ?`, args: [chatId] });
  if (userRes.rows.length > 0) {
    allowedUsersCache.add(chatId);
    return true;
  }
  return false;
}

bot.on('message', async (msg) => {
  const chatId = msg.chat.id.toString();
  const text = msg.text;
  if (!text) return;

  try {
    // 1. Kiểm tra xem user đã được phép dùng chưa (sử dụng in-memory cache)
    const isAllowed = await isUserAllowed(chatId);

    if (!isAllowed) {
      if (text === config.inviteCode) {
        await db.execute({ sql: `INSERT INTO allowed_users (chat_id, joined_at) VALUES (?, ?)`, args: [chatId, Date.now()] });
        allowedUsersCache.add(chatId);
        return bot.sendMessage(
          chatId,
          '✅ *Xác thực thành công! Chào mừng bạn.*\n\n' +
          '📌 **1. QUẢN LÝ DEADLINE:**\n' +
          '`Nội dung, giờ/phút/ngày/tháng, trước bao lâu`\n' +
          'VD: `Họp team, 15/30, 30p`\n\n' +
          '💰 **2. QUẢN LÝ 4 HỦ TIỀN BẠC:**\n' +
          '• `Ăn uống` (350k/tuần)\n' +
          '• `Lặt vặt` (150k/tuần: giặt đồ, xăng, lặt vặt)\n' +
          '• `Trả nợ` (3.000.000 đ/tháng)\n' +
          '• `Tiết kiệm` (Mục tiêu 550k/tháng)\n\n' +
          'Cú pháp: `+/-số tiền, tag, nội dung, thời gian`\n' +
          'VD: `-50k, ăn uống, cơm trưa` | `-30k, xăng` | `+200k, tiết kiệm`\n\n' +
          '🌐 Xem app: gõ `/web` | 📊 Tài chính: gõ `/finance` | ❓ Hướng dẫn: nhắn `?`',
          { parse_mode: 'Markdown' }
        );
      } else {
        return bot.sendMessage(chatId, '🔒 Bot này là riêng tư. Vui lòng nhập Mã Mời để có thể sử dụng:');
      }
    }

    const trimmedText = text.trim();
    const lowerText = trimmedText.toLowerCase();

    // 2. Xử lý lệnh lấy pass Web
    if (lowerText === '/web') {
      const pin = Math.floor(100000 + Math.random() * 900000).toString(); // Mã 6 số ngẫu nhiên
      await db.execute({ sql: `UPDATE allowed_users SET web_pin = ? WHERE chat_id = ?`, args: [pin, chatId] });
      return bot.sendMessage(
        chatId,
        `🌐 **THÔNG TIN ĐĂNG NHẬP WEB**\n\n` +
        `- ID Đăng nhập: \`${chatId}\`\n` +
        `- Mật khẩu (PIN): \`${pin}\`\n\n` +
        `Hãy truy cập trang web để quản lý Deadline và Quản lý Tiền bạc một cách trực quan!`,
        { parse_mode: 'Markdown' }
      );
    }

    // Bảng hướng dẫn giao tiếp với bot khi nhắn "?" hoặc "/help", "/start"
    if (trimmedText === '?' || lowerText === '/start' || lowerText === '/help') {
      return bot.sendMessage(
        chatId,
        `📖 **HƯỚNG DẪN NHANH**\n\n` +
        `💰 **1. TÀI CHÍNH (4 HỦ)**\n` +
        `• **Cú pháp:** \`+/-số tiền, tag, nội dung, thời gian\`\n` +
        `• **4 Hủ chuẩn:**\n` +
        `  - *Ăn uống*: 350k/tuần\n` +
        `  - *Lặt vặt*: 150k/tuần (giặt đồ, xăng xe, mua lặt vặt)\n` +
        `  - *Trả nợ*: 3.000.000 đ/tháng (giảm khi trả nợ)\n` +
        `  - *Tiết kiệm*: Mục tiêu 550k/tháng\n` +
        `• **Ví dụ:** \`-45k, cơm trưa\` | \`-30k, xăng\` | \`-500k, trả nợ\` | \`+200k\`\n\n` +
        `⏰ **2. DEADLINE**\n` +
        `• **Cú pháp:** \`Nội dung, giờ/phút/ngày/tháng, trước bao lâu\`\n` +
        `• **Ví dụ:** \`Họp team, 15/30, 30p\`\n\n` +
        `📋 **3. LỆNH:**\n` +
        `• \`/finance\` : Xem tình hình hiện tại\n` +
        `• \`/baocao\` : Báo cáo tổng kết tuần\n` +
        `• \`/reset\` : Reset tuần (350k + 150k)\n` +
        `• \`/reset_thang\` : Reset tháng (Nợ 3tr, Tiết kiệm 0/550k)\n` +
        `• \`/web\` : Lấy mã PIN đăng nhập App`,
        { parse_mode: 'Markdown' }
      );
    }

    // Lệnh xem tình hình tài chính hiện tại (/finance)
    if (
      lowerText === '/finance' ||
      lowerText === '/tien' ||
      lowerText === '/vi' ||
      lowerText === '/funds' ||
      lowerText === '/wallet'
    ) {
      const overview = await financeService.getOverview(chatId);
      let reply = `💰 **TÌNH HÌNH TÀI CHÍNH**\n\n`;
      reply += `💳 **Tổng tiền:** \`${formatMoney(overview.totalBalance)}\`\n\n`;

      reply += `📊 **Tiến độ tuần:**\n`;
      reply += `• Hạn mức: \`${formatMoney(overview.weeklyBudget)}\`\n`;
      reply += `• Đã chi: \`${formatMoney(overview.spentThisWeek)}\`\n`;
      if (overview.remainingWeek >= 0) {
        reply += `• Còn lại: \`${formatMoney(overview.remainingWeek)}\` 🟢\n\n`;
      } else {
        reply += `• Vượt mức: \`${formatMoney(Math.abs(overview.remainingWeek))}\` 🔴\n\n`;
      }

      reply += `🏦 **4 Hủ:**\n`;
      reply += `• **Ăn uống:** \`${formatMoney(overview.foodBalance)}\` / 350.000 đ\n`;
      reply += `• **Lặt vặt:** \`${formatMoney(overview.miscBalance)}\` / 150.000 đ\n`;
      reply += `• **Trả nợ (còn lại):** \`${formatMoney(overview.debtBalance)}\` / 3.000.000 đ\n`;
      reply += `• **Tiết kiệm:** \`${formatMoney(overview.savingsBalance)}\` / 550.000 đ\n\n`;

      reply += `💡 Gõ \`/baocao\` xem tổng kết | \`/reset\` reset tuần`;

      return bot.sendMessage(chatId, reply, { parse_mode: 'Markdown' });
    }

    // Lệnh xem báo cáo tổng kết tuần (/baocao hoặc /report)
    if (
      lowerText === '/baocao' ||
      lowerText === '/report' ||
      lowerText === '/tongket' ||
      lowerText === '/tongkettuan' ||
      lowerText.startsWith('/baocao ') ||
      lowerText.startsWith('/report ')
    ) {
      const isCurrent = lowerText.includes('tuannay') || lowerText.includes('nay');
      const offset = isCurrent ? 0 : -1;
      const reportMsg = await buildWeeklyReportTelegramMessage(chatId, offset);
      return bot.sendMessage(chatId, reportMsg.text, {
        parse_mode: 'Markdown',
        reply_markup: reportMsg.replyMarkup
      });
    }

    // Lệnh reset tuần thủ công (/reset hoặc /reset_tuan)
    if (
      lowerText === '/reset' ||
      lowerText === '/reset_tuan' ||
      lowerText === '/resettuan'
    ) {
      return bot.sendMessage(
        chatId,
        `⚠️ *XÁC NHẬN RESET TUẦN*\n\n` +
        `Đặt lại *Ăn uống* (350k), *Lặt vặt* (150k) và *Tiến độ tuần* về 0 đ?\n` +
        `*(Tổng tiền không thay đổi)*`,
        {
          parse_mode: 'Markdown',
          reply_markup: {
            inline_keyboard: [
              [
                { text: '✅ Xác nhận Reset Tuần', callback_data: 'confirm_reset_weekly' },
                { text: '❌ Hủy', callback_data: 'cancel_reset_weekly' }
              ]
            ]
          }
        }
      );
    }

    // Lệnh reset tháng thủ công (/reset_thang)
    if (
      lowerText === '/reset_thang' ||
      lowerText === '/resetthang'
    ) {
      return bot.sendMessage(
        chatId,
        `⚠️ *XÁC NHẬN RESET THÁNG*\n\n` +
        `Đặt lại *Trả nợ* về \`3.000.000 đ\` và *Tiết kiệm* về \`0 / 550.000 đ\`?\n` +
        `*(Tổng tiền không thay đổi)*`,
        {
          parse_mode: 'Markdown',
          reply_markup: {
            inline_keyboard: [
              [
                { text: '✅ Xác nhận Reset Tháng', callback_data: 'confirm_reset_monthly' },
                { text: '❌ Hủy', callback_data: 'cancel_reset_monthly' }
              ]
            ]
          }
        }
      );
    }

    const msgId = msg.message_id;

    // 3. Kiểm tra xem tin nhắn có phải là giao dịch Tiền bạc hay không
    const financeData = parseFinanceMessage(text);
    if (financeData && financeData.isFinance) {
      pendingFinances.set(chatId, financeData);

      const typeLabel = financeData.type === 'income' ? '🟢 Thu nhập (+)' : '🔴 Chi tiêu (-)';
      const timeStr = formatTime(financeData.transactionTime);
      const timeNote = financeData.hasCustomTime ? '' : ' *(Mặc định thời điểm nhập)*';

      const reply = `💰 **XÁC NHẬN GIAO DỊCH TIỀN BẠC**\n\n`
                  + `🏷️ Phân loại: ${typeLabel}\n`
                  + `💵 Số tiền: *${formatMoney(financeData.amount)}*\n`
                  + `🏦 Quỹ: *${financeData.fundName}*\n`
                  + `📝 Nội dung: *${financeData.description}*\n`
                  + `🕒 Thời gian: *${timeStr}*${timeNote}`;

      const options = {
        parse_mode: 'Markdown',
        reply_to_message_id: msgId,
        reply_markup: {
          inline_keyboard: [
            [{ text: '✅ Xác nhận OK', callback_data: 'confirm_finance_ok' }],
            [{ text: '✏️ Nhập lại', callback_data: 'confirm_finance_edit' }]
          ]
        }
      };

      return bot.sendMessage(chatId, reply, options);
    }

    // 4. Nếu không phải tiền bạc, xử lý như tin nhắn tạo Deadline
    const parsedData = parseMessage(text);
    pendingDeadlines.set(chatId, parsedData);

    const reply = `📌 **XÁC NHẬN DEADLINE**\n\n`
                + `📝 Nội dung: *${parsedData.title}*\n`
                + `📅 Hạn: *${formatTime(parsedData.deadline_time)}*\n`
                + `⏳ Nhắc trước: *${parsedData.remind_before_minutes} phút*`;

    const options = {
      parse_mode: 'Markdown',
      reply_to_message_id: msgId,
      reply_markup: {
        inline_keyboard: [
          [{ text: '✅ Xác nhận OK', callback_data: 'confirm_ok' }],
          [{ text: '✏️ Nhập lại', callback_data: 'confirm_edit' }]
        ]
      }
    };

    bot.sendMessage(chatId, reply, options);

  } catch (error) {
    if (
      error.message.includes('Sai định dạng') ||
      error.message.includes('thời gian sai') ||
      error.message.includes('Không tìm thấy số tiền') ||
      error.message.includes('Ngày giờ không hợp lệ')
    ) {
      bot.sendMessage(chatId, `❌ Lỗi: ${error.message}`);
    } else {
      console.error(error);
      bot.sendMessage(chatId, `❌ Đã có lỗi xảy ra trong quá trình xử lý.`);
    }
  }
});

// Tạo nội dung tin nhắn báo cáo chi tiết tình hình quỹ và tổng số dư sau giao dịch
function buildTransactionReport(result, overview, titlePrefix = '') {
  const typeLabel = result.type === 'income' ? '🟢 Thu / Nạp (+)' : '🔴 Chi / Trả (-)';
  const fundName = result.fund_name;
  const fundBal = result.fund_balance;

  let fundStatus = '';
  if (fundName === 'Ăn uống' || fundName === 'Lặt vặt' || fundName === 'Tiêu dùng' || fundName === 'Phát sinh') {
    if (fundBal >= 0) {
      fundStatus = `• Còn lại trong hủ: \`${formatMoney(fundBal)}\` 🟢`;
    } else {
      fundStatus = `• Số dư hủ: \`${formatMoney(fundBal)}\` 🔴 (Vượt \`${formatMoney(Math.abs(fundBal))}\`)`;
    }
  } else if (fundName === 'Trả nợ') {
    if (fundBal > 0) {
      fundStatus = `• Nợ còn phải trả: \`${formatMoney(fundBal)}\` / 3.000.000 đ`;
    } else {
      fundStatus = `• Đã trả hết nợ tháng này (\`${formatMoney(fundBal)}\`) 🟢`;
    }
  } else if (fundName === 'Tiết kiệm') {
    const pct = Math.min(100, Math.round((Math.max(0, fundBal) / 550000) * 100));
    fundStatus = `• Đã fill tháng này: \`${formatMoney(fundBal)}\` / 550.000 đ (${pct}%) 🟢`;
  }

  const heading = titlePrefix ? `✅ **${titlePrefix}**` : `✅ **ĐÃ LƯU GIAO DỊCH**`;

  let report = `${heading}\n\n`
             + `🏷️ Phân loại: ${typeLabel}\n`
             + `💵 Số tiền: *${formatMoney(result.amount)}*\n`
             + `📝 Nội dung: *${result.description}*\n`
             + `🕒 Thời gian: *${formatTime(result.created_at)}*\n\n`
             + `🏦 **HỦ [${fundName}]:**\n`
             + `${fundStatus}\n\n`
             + `💳 **TỔNG TIỀN:** \`${formatMoney(result.total_balance)}\``;

  if (fundName !== 'Trả nợ' && fundName !== 'Tiết kiệm') {
    report += `\n\n📊 **Tiến độ tuần:**\n`
            + `• Đã chi: \`${formatMoney(overview.spentThisWeek)}\` / ${formatMoney(overview.weeklyBudget)}\n`
            + (overview.remainingWeek >= 0
                ? `• Còn lại: \`${formatMoney(overview.remainingWeek)}\` 🟢`
                : `• Vượt mức: \`${formatMoney(Math.abs(overview.remainingWeek))}\` 🔴`);
  }

  return report;
}

// Xây dựng tin nhắn báo cáo tổng kết tuần gửi qua Telegram
async function buildWeeklyReportTelegramMessage(chatId, offset = -1) {
  const report = await financeService.getWeeklyReport(chatId, offset);
  const isPrevious = offset === -1;
  const cycleTitle = isPrevious ? 'TUẦN VỪA QUA (ĐÃ XONG)' : 'TUẦN NÀY (HIỆN TẠI)';

  let text = `📊 **BÁO CÁO ${cycleTitle}**\n`
           + `🗓️ *${report.startDateStr} - ${report.endDateStr}*\n\n`
           + `💸 **ĐÃ XÀI TUẦN:** \`${formatMoney(report.totalSpent)}\`\n`
           + `• Ăn uống: \`${formatMoney(report.foodSpent)}\`\n`
           + `• Lặt vặt: \`${formatMoney(report.miscSpent)}\`\n\n`
           + `💰 **TIẾT KIỆM ĐƯỢC:** \`${formatMoney(report.savingsIncome)}\`\n\n`
           + `💳 **TRẢ NỢ ĐƯỢC:** \`${formatMoney(report.debtPaid)}\`\n\n`
           + `💡 Bấm nút bên dưới hoặc gõ \`/reset\` khi muốn sang tuần mới.`;

  const replyMarkup = {
    inline_keyboard: [
      [
        { text: isPrevious ? '▶️ Tuần Này' : '◀️ Tuần Trước', callback_data: isPrevious ? 'report_view_curr' : 'report_view_prev' },
        { text: '🔄 Reset Tuần', callback_data: 'confirm_reset_weekly' }
      ]
    ]
  };

  return { text, replyMarkup };
}

// Cron tự động gửi báo cáo khi kết thúc tuần (T2 - CN)
async function checkWeeklyReportCron() {
  const now = dayjs().tz('Asia/Ho_Chi_Minh');
  const dayOfWeek = now.day(); // 0: CN, 1: T2

  // Kích hoạt vào Thứ Hai hoặc Chủ Nhật đêm lúc >= 23:55
  const isEndOfWeek = (dayOfWeek === 1) || (dayOfWeek === 0 && now.hour() === 23 && now.minute() >= 55);
  if (!isEndOfWeek) return;

  const prevWeek = financeService.getCurrentWeekRange(-1);
  const targetWeekKey = prevWeek.weekKey;

  const usersRes = await db.execute(`SELECT chat_id FROM allowed_users`);
  for (const row of usersRes.rows) {
    const chatId = row.chat_id;
    try {
      const stateRes = await db.execute({
        sql: `SELECT last_weekly_report_week FROM user_finance_state WHERE chat_id = ?`,
        args: [chatId]
      });
      const lastSent = stateRes.rows[0] ? stateRes.rows[0].last_weekly_report_week : null;
      if (lastSent === targetWeekKey) continue;

      const reportMsg = await buildWeeklyReportTelegramMessage(chatId, -1);
      await bot.sendMessage(chatId, `🔔 **THÔNG BÁO TỰ ĐỘNG KẾT THÚC TUẦN**\n\n` + reportMsg.text, {
        parse_mode: 'Markdown',
        reply_markup: reportMsg.replyMarkup
      });

      await db.execute({
        sql: `UPDATE user_finance_state SET last_weekly_report_week = ?, updated_at = ? WHERE chat_id = ?`,
        args: [targetWeekKey, Date.now(), chatId]
      });
    } catch (err) {
      console.warn(`Lỗi gửi báo cáo tự động tuần cho user ${chatId}:`, err.message);
    }
  }
}

bot.on('callback_query', async (query) => {
  const chatId = query.message.chat.id.toString();
  const messageId = query.message.message_id;
  const action = query.data;

  try {
    // XEM BÁO CÁO TUẦN NÀY / TUẦN TRƯỚC
    if (action === 'report_view_curr') {
      const reportMsg = await buildWeeklyReportTelegramMessage(chatId, 0);
      return bot.editMessageText(reportMsg.text, {
        chat_id: chatId,
        message_id: messageId,
        parse_mode: 'Markdown',
        reply_markup: reportMsg.replyMarkup
      });
    }

    else if (action === 'report_view_prev') {
      const reportMsg = await buildWeeklyReportTelegramMessage(chatId, -1);
      return bot.editMessageText(reportMsg.text, {
        chat_id: chatId,
        message_id: messageId,
        parse_mode: 'Markdown',
        reply_markup: reportMsg.replyMarkup
      });
    }

    // XÁC NHẬN RESET TIẾN ĐỘ TUẦN
    else if (action === 'confirm_reset_weekly') {
      await financeService.resetWeeklyProgress(chatId);
      return bot.editMessageText(
        `🔄 *ĐÃ RESET TUẦN!*\n\n` +
        `• Ăn uống: *350.000 đ* | Lặt vặt: *150.000 đ*\n` +
        `• Tiến độ tuần: *0 đ*\n` +
        `• Tổng tiền giữ nguyên.`,
        { chat_id: chatId, message_id: messageId, parse_mode: 'Markdown' }
      );
    }

    else if (action === 'cancel_reset_weekly') {
      return bot.editMessageText('Đã hủy reset tuần.', { chat_id: chatId, message_id: messageId });
    }

    // XÁC NHẬN RESET THÁNG
    else if (action === 'confirm_reset_monthly') {
      await financeService.resetMonthlyFunds(chatId);
      return bot.editMessageText(
        `🔄 *ĐÃ RESET THÁNG!*\n\n` +
        `• Trả nợ: *3.000.000 đ* | Tiết kiệm: *0 / 550.000 đ*\n` +
        `• Tổng tiền giữ nguyên.`,
        { chat_id: chatId, message_id: messageId, parse_mode: 'Markdown' }
      );
    }

    else if (action === 'cancel_reset_monthly') {
      return bot.editMessageText('Đã hủy reset tháng.', { chat_id: chatId, message_id: messageId });
    }

    // XÁC NHẬN GIAO DỊCH TIỀN BẠC
    else if (action === 'confirm_finance_ok') {
      const data = pendingFinances.get(chatId);
      if (!data) return bot.answerCallbackQuery(query.id, { text: 'Không tìm thấy giao dịch chờ xác nhận!' });

      const result = await financeService.addTransaction(chatId, data);
      pendingFinances.delete(chatId);

      const overview = await financeService.getOverview(chatId);
      const confirmMsg = buildTransactionReport(result, overview, 'ĐÃ LƯU GIAO DỊCH THÀNH CÔNG!');

      bot.editMessageText(confirmMsg, { chat_id: chatId, message_id: messageId, parse_mode: 'Markdown' });
    }

    else if (action === 'confirm_finance_edit') {
      pendingFinances.delete(chatId);
      bot.editMessageText('✏️ Đã hủy. Vui lòng nhập lại tin nhắn theo đúng định dạng.', { chat_id: chatId, message_id: messageId });
    }

    // XÁC NHẬN DEADLINE
    else if (action === 'confirm_ok') {
      const data = pendingDeadlines.get(chatId);
      if (!data) return bot.answerCallbackQuery(query.id, { text: 'Không tìm thấy dữ liệu chờ xác nhận!' });

      await db.execute({
        sql: `INSERT INTO deadlines (chat_id, title, deadline_time, remind_before_minutes, created_at) VALUES (?, ?, ?, ?, ?)`,
        args: [chatId, data.title, data.deadline_time, data.remind_before_minutes, Date.now()]
      });
      
      bot.editMessageText(`✅ Đã lưu deadline: *${data.title}*`, { chat_id: chatId, message_id: messageId, parse_mode: 'Markdown' });
      pendingDeadlines.delete(chatId);
    } 
    
    else if (action === 'confirm_edit') {
      pendingDeadlines.delete(chatId);
      bot.editMessageText('✏️ Vui lòng nhập lại tin nhắn theo đúng định dạng.', { chat_id: chatId, message_id: messageId });
    }

    // BÁO LẠI (SNOOZE) DEADLINE
    else if (action.startsWith('snooze_')) {
      const parts = action.split('_');
      const deadlineId = parts[1];
      const snoozeMinutes = parseInt(parts[2]);
      
      const result = await db.execute({
        sql: `SELECT * FROM deadlines WHERE id = ? AND chat_id = ?`,
        args: [deadlineId, chatId]
      });
      
      const row = result.rows[0];
      if (row) {
        const wasAlarming = row.remind_before_minutes <= -6;
        const timeLeftMinutes = Math.floor((row.deadline_time - Date.now()) / 60000);
        const newRemindBefore = timeLeftMinutes - snoozeMinutes;
        
        await db.execute({
          sql: `UPDATE deadlines SET notified = 0, remind_before_minutes = ? WHERE id = ?`,
          args: [newRemindBefore, deadlineId]
        });
        
        bot.editMessageText(query.message.text + `\n\n🔄 *Đã báo lại sau ${snoozeMinutes} phút*`, { chat_id: chatId, message_id: messageId, parse_mode: 'Markdown' });
        
        if (wasAlarming) {
          bot.sendMessage(chatId, `[TATBAOTHUC] 🛑 Đã tạm tắt còi báo động!`);
        }
      }
    }
    
    // HOÀN THÀNH DEADLINE
    else if (action.startsWith('done_')) {
      const deadlineId = action.split('_')[1];
      
      const result = await db.execute({
        sql: `SELECT remind_before_minutes FROM deadlines WHERE id = ? AND chat_id = ?`,
        args: [deadlineId, chatId]
      });
      const row = result.rows[0];
      const wasAlarming = row && row.remind_before_minutes <= -6;

      await db.execute({
        sql: `UPDATE deadlines SET status = 'completed' WHERE id = ? AND chat_id = ?`,
        args: [deadlineId, chatId]
      });
      bot.editMessageText(query.message.text + `\n\n✅ *Đã hoàn thành!*`, { chat_id: chatId, message_id: messageId, parse_mode: 'Markdown' });
      
      if (wasAlarming) {
        bot.sendMessage(chatId, `[TATBAOTHUC] 🛑 Đã tắt còi báo động!`);
      }
    }
  } catch (error) {
    console.error('Lỗi khi xử lý callback query:', error);
  }

  bot.answerCallbackQuery(query.id);
});

function sendMessage(chatId, text, options) {
  return bot.sendMessage(chatId, text, options);
}

module.exports = {
  bot,
  sendMessage,
  buildTransactionReport,
  buildWeeklyReportTelegramMessage,
  checkWeeklyReportCron
};
