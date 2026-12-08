let currentDeadlineStatus = 'active';
let currentFinanceFilter = 'all';
let currentTransType = 'expense';
let storedSection = localStorage.getItem('activeSection');
if (!storedSection || storedSection === 'finance') storedSection = 'record';
let currentSection = storedSection;
let myChatId = localStorage.getItem('chatId');
let overviewData = null;
let deferredInstallPrompt = null;

// Đăng ký Service Worker cho Android PWA
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((err) => {
      console.warn('ServiceWorker registration failed:', err);
    });
  });
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  const installBtn = document.getElementById('install-pwa-btn');
  if (installBtn) installBtn.style.display = 'inline-flex';
});

window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  const installBtn = document.getElementById('install-pwa-btn');
  if (installBtn) installBtn.style.display = 'none';
  showToast('Đã cài ứng dụng lên màn hình chính!');
});

async function handleInstallPwa() {
  if (!deferredInstallPrompt) {
    handleShowInstallHelp();
    return;
  }
  deferredInstallPrompt.prompt();
  const choice = await deferredInstallPrompt.userChoice;
  if (choice && choice.outcome === 'accepted') {
    deferredInstallPrompt = null;
  }
}

function handleShowInstallHelp() {
  showModal({
    title: 'Ghim lên màn hình Android',
    desc: '1. Mở trang này bằng Chrome trên Android.\n2. Chạm nút 3 chấm góc trên bên phải.\n3. Chọn "Thêm vào màn hình chính" hoặc "Cài đặt ứng dụng".',
    mode: 'info',
    confirmText: 'Đã hiểu'
  });
}

// Khởi động khi tải trang
if (myChatId) {
  showAppView();
}

function showAppView() {
  document.getElementById('login-container').style.display = 'none';
  document.getElementById('app-container').style.display = 'block';
  switchSection(currentSection);
}

// Chuyển đổi tab Bottom Navigation: Ghi chép <-> Hủ tiền <-> Deadline
function switchSection(section) {
  if (section === 'finance') section = 'record';
  currentSection = section;
  localStorage.setItem('activeSection', section);

  const recordBtn = document.getElementById('nav-record-btn');
  const fundsBtn = document.getElementById('nav-funds-btn');
  const deadlineBtn = document.getElementById('nav-deadline-btn');
  const recordSec = document.getElementById('section-record');
  const fundsSec = document.getElementById('section-funds');
  const deadlineSec = document.getElementById('section-deadline');
  const titleEl = document.getElementById('app-header-title');

  recordBtn.classList.toggle('active', section === 'record');
  fundsBtn.classList.toggle('active', section === 'funds');
  deadlineBtn.classList.toggle('active', section === 'deadline');

  recordSec.style.display = section === 'record' ? 'block' : 'none';
  fundsSec.style.display = section === 'funds' ? 'block' : 'none';
  deadlineSec.style.display = section === 'deadline' ? 'block' : 'none';

  if (section === 'deadline') {
    if (titleEl) titleEl.textContent = 'Deadline';
    loadDeadlines();
  } else if (section === 'funds') {
    if (titleEl) titleEl.textContent = 'Hủ & Tổng tiền';
    loadFinanceOverview();
  } else {
    if (titleEl) titleEl.textContent = 'Ghi giao dịch';
    loadFinanceOverview();
    loadTransactions(currentFinanceFilter);
  }
}

// Đăng nhập
async function login() {
  const chatId = document.getElementById('chat-id-input').value.trim();
  const pin = document.getElementById('pin-input').value.trim();
  const errorEl = document.getElementById('login-error');

  if (!chatId || !pin) return;

  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chatId, pin })
    });

    const data = await res.json();
    if (data.success) {
      localStorage.setItem('chatId', chatId);
      myChatId = chatId;
      errorEl.style.display = 'none';
      showAppView();
    } else {
      errorEl.textContent = 'Sai ID hoặc mã PIN';
      errorEl.style.display = 'block';
    }
  } catch (err) {
    errorEl.textContent = 'Lỗi kết nối máy chủ';
    errorEl.style.display = 'block';
  }
}

// Đăng xuất
function logout() {
  localStorage.removeItem('chatId');
  myChatId = null;
  document.getElementById('login-container').style.display = 'flex';
  document.getElementById('app-container').style.display = 'none';
  document.getElementById('chat-id-input').value = '';
  document.getElementById('pin-input').value = '';
}

// ================= PHẦN QUẢN LÝ DEADLINE =================

async function loadDeadlines(status = currentDeadlineStatus) {
  if (!myChatId) return;
  currentDeadlineStatus = status;

  const tabs = document.querySelectorAll('#deadline-tabs .chip-btn');
  tabs.forEach((btn) => btn.classList.remove('active'));
  if (tabs.length >= 2) {
    tabs[status === 'active' ? 0 : 1].classList.add('active');
  }

  try {
    const res = await fetch(`/api/deadlines?status=${status}&chatId=${myChatId}`);
    const data = await res.json();

    const listEl = document.getElementById('deadline-list');
    listEl.innerHTML = '';

    if (!Array.isArray(data) || data.length === 0) {
      listEl.innerHTML = `<div class="empty-state">Không có deadline nào.</div>`;
      return;
    }

    data.forEach((item) => {
      const formattedTime = dayjs(item.deadline_time).format('HH:mm DD/MM/YYYY');
      const remindTime = dayjs(item.deadline_time - item.remind_before_minutes * 60000).format('HH:mm DD/MM/YYYY');

      const card = document.createElement('div');
      card.className = `deadline-card ${status === 'completed' ? 'completed' : ''}`;

      card.innerHTML = `
        <div class="deadline-info">
          <h3>${escapeHtml(item.title)}</h3>
          <p>Hạn: ${formattedTime}</p>
          <p>Nhắc: ${remindTime}</p>
        </div>
        <div class="deadline-actions">
          ${status === 'active'
            ? `<button type="button" class="btn-outline-sm" onclick="markDeadlineDone(${item.id})">Xong</button>`
            : `<button type="button" class="btn-outline-sm" onclick="markDeadlineActive(${item.id})">Mở lại</button>`}
          <button type="button" class="icon-del-btn" onclick="deleteDeadline(${item.id})" title="Xóa">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="3 6 5 6 21 6"></polyline>
              <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
              <path d="M10 11v6"></path>
              <path d="M14 11v6"></path>
            </svg>
          </button>
        </div>
      `;
      listEl.appendChild(card);
    });
  } catch (err) {
    console.error('Lỗi khi tải deadlines:', err);
  }
}

async function markDeadlineDone(id) {
  await fetch(`/api/deadlines/${id}/status`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'completed', chatId: myChatId })
  });
  loadDeadlines();
}

async function markDeadlineActive(id) {
  await fetch(`/api/deadlines/${id}/status`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'active', chatId: myChatId })
  });
  loadDeadlines();
}

function deleteDeadline(id) {
  showModal({
    title: 'Xóa deadline',
    desc: 'Bạn muốn xóa deadline này?',
    mode: 'confirm',
    confirmText: 'Xóa',
    onConfirm: async () => {
      await fetch(`/api/deadlines/${id}?chatId=${myChatId}`, { method: 'DELETE' });
      closeModal();
      showToast('Đã xóa deadline');
      loadDeadlines();
    }
  });
}

// ================= PHẦN QUẢN LÝ TÀI CHÍNH =================

function formatMoney(amount) {
  const num = Number(amount) || 0;
  const sign = num < 0 ? '-' : '';
  return sign + Math.abs(num).toLocaleString('vi-VN') + ' đ';
}

async function loadFinanceOverview() {
  if (!myChatId) return;

  try {
    const res = await fetch(`/api/finance/overview?chatId=${myChatId}`);
    const data = await res.json();
    if (!res.ok || !data || !Array.isArray(data.funds)) {
      console.error('Lỗi tải tổng quan:', data ? data.error : 'Không có dữ liệu');
      return;
    }
    overviewData = data;

    document.getElementById('total-balance-display').textContent = formatMoney(data.totalBalance);
    document.getElementById('weekly-budget-display').textContent = formatMoney(data.weeklyBudget);

    const recTotalEl = document.getElementById('record-total-balance');
    const recWeekEl = document.getElementById('record-week-remaining');
    if (recTotalEl) recTotalEl.textContent = formatMoney(data.totalBalance);
    if (recWeekEl) {
      recWeekEl.textContent = formatMoney(data.remainingWeek);
      recWeekEl.classList.toggle('warn', data.remainingWeek < 0);
    }

    if (!isDraggingSlider) {
      updateProgressSliderUI(data.spentThisWeek, data.weeklyBudget);
    }
    initProgressSliderEvents();

    renderFunds(data.funds, data);
  } catch (err) {
    console.error('Lỗi khi tải tổng quan:', err);
  }
}

let isDraggingSlider = false;

// Cập nhật thanh kéo chi tiêu tuần (màu phẳng, không gradient)
function updateProgressSliderUI(spentVal, budgetVal) {
  const slider = document.getElementById('budget-progress-slider');
  const fillEl = document.getElementById('weekly-track-fill');
  if (!slider) return;

  const budget = budgetVal || (overviewData ? overviewData.weeklyBudget : 500000) || 500000;
  const spent = spentVal !== undefined ? Number(spentVal) : (overviewData ? overviewData.spentThisWeek : 0);
  const remaining = budget - spent;

  const maxVal = Math.max(budget, spent);
  slider.max = maxVal;
  slider.step = 5000;
  slider.value = spent;

  const percentage = Math.round((spent / (budget || 1)) * 100);
  const fillPercent = Math.min(100, Math.max(0, Math.round((spent / (maxVal || 1)) * 100)));

  if (fillEl) {
    fillEl.style.width = `${fillPercent}%`;
    fillEl.classList.remove('warn', 'danger');
    if (percentage >= 100 || remaining < 0) {
      fillEl.classList.add('danger');
    } else if (percentage >= 75) {
      fillEl.classList.add('warn');
    }
  }

  document.getElementById('weekly-spent-display').textContent = formatMoney(spent);
  const remainingEl = document.getElementById('weekly-remaining-display');
  remainingEl.textContent = formatMoney(remaining);
  remainingEl.style.color = remaining < 0 ? 'var(--danger)' : 'var(--primary)';

  const progressText = document.getElementById('budget-progress-text');
  if (progressText) {
    if (percentage >= 100 || remaining < 0) {
      progressText.innerHTML = `<strong style="color: var(--danger)">Vượt hạn mức (${percentage}%)</strong>`;
    } else if (percentage >= 75) {
      progressText.innerHTML = `<span style="color: var(--warning)">${percentage}% (${formatMoney(spent)} / ${formatMoney(budget)})</span>`;
    } else {
      progressText.textContent = `${percentage}% (${formatMoney(spent)} / ${formatMoney(budget)})`;
    }
  }
}

function initProgressSliderEvents() {
  const slider = document.getElementById('budget-progress-slider');
  if (!slider || slider.dataset.initialized) return;
  slider.dataset.initialized = 'true';

  slider.addEventListener('input', (e) => {
    isDraggingSlider = true;
    const spentVal = Number(e.target.value);
    const budgetVal = overviewData ? overviewData.weeklyBudget : 500000;
    updateProgressSliderUI(spentVal, budgetVal);
  });

  slider.addEventListener('change', async (e) => {
    isDraggingSlider = false;
    const spentVal = Number(e.target.value);
    await saveWeeklySpent(spentVal);
  });
}

async function saveWeeklySpent(amountVal) {
  try {
    const res = await fetch('/api/finance/weekly-spent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chatId: myChatId, spent: amountVal })
    });
    const result = await res.json();
    if (result.success) {
      if (result.overview) overviewData = result.overview;
      loadFinanceOverview();
      showToast('Đã cập nhật chi tiêu tuần');
    } else {
      showToast(result.error || 'Không thể lưu', true);
    }
  } catch (err) {
    showToast('Lỗi kết nối', true);
  }
}

function handleEditWeeklySpent() {
  const currentSpent = overviewData ? overviewData.spentThisWeek : 0;
  showModal({
    title: 'Sửa đã chi tuần',
    desc: 'Nhập số tiền đã chi tuần này:',
    defaultValue: currentSpent,
    placeholder: 'VD: 200k',
    onConfirm: async (val) => {
      try {
        const res = await fetch('/api/finance/weekly-spent', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chatId: myChatId, spent: val.trim() })
        });
        const result = await res.json();
        if (result.success) {
          closeModal();
          showToast('Đã cập nhật chi tiêu tuần');
          if (result.overview) overviewData = result.overview;
          loadFinanceOverview();
        } else {
          showModalError(result.error || 'Không thể lưu');
        }
      } catch (err) {
        showModalError('Lỗi kết nối');
      }
    }
  });
}

function handleEditWeeklyBudget() {
  const currentBudget = overviewData ? overviewData.weeklyBudget : 500000;
  showModal({
    title: 'Sửa hạn mức tuần',
    desc: 'Nhập hạn mức tuần mới:',
    defaultValue: currentBudget,
    placeholder: 'VD: 500k',
    onConfirm: async (val) => {
      try {
        const res = await fetch('/api/finance/weekly-budget', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chatId: myChatId, amount: val.trim() })
        });
        const result = await res.json();
        if (result.success) {
          closeModal();
          showToast('Đã cập nhật hạn mức tuần');
          loadFinanceOverview();
        } else {
          showModalError(result.error || 'Không thể cập nhật');
        }
      } catch (err) {
        showModalError('Lỗi kết nối');
      }
    }
  });
}

// Icon SVG cho 4 hủ
function getFundSvg(name) {
  if (name === 'Ăn uống') {
    return `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2"></path><path d="M7 2v20"></path><path d="M21 15V2v0a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7"></path></svg>`;
  }
  if (name === 'Lặt vặt') {
    return `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"></path><line x1="3" y1="6" x2="21" y2="6"></line><path d="M16 10a4 4 0 0 1-8 0"></path></svg>`;
  }
  if (name === 'Trả nợ') {
    return `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="1" y="4" width="22" height="16" rx="2" ry="2"></rect><line x1="1" y1="10" x2="23" y2="10"></line></svg>`;
  }
  return `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 5c-1.5 0-2.8 1.4-3 2-3.5-1.5-11-.3-11 5 0 1.8 0 3 2 4.5V20h4v-2h3v2h4v-4c1-.5 1.7-1 2-2h2v-4h-2c0-1-.5-1.5-1-2V5z"></path><path d="M2 9v1c0 1.1.9 2 2 2h1"></path></svg>`;
}

// Render 4 Hủ (ngắn gọn, rõ ràng, có thanh tiến độ phẳng)
function renderFunds(funds, overview) {
  const fundsList = document.getElementById('funds-list');
  fundsList.innerHTML = '';

  if (!Array.isArray(funds)) return;

  const debtTarget = (overview && overview.debtTarget) || 3000000;
  const savingsTarget = (overview && overview.savingsTarget) || 550000;

  funds.forEach((fund) => {
    const card = document.createElement('div');
    card.className = 'fund-card';
    const bal = Number(fund.balance) || 0;

    let balClass = '';
    let subLeft = '';
    let subRight = '';
    let barPercent = 0;
    let barClass = '';

    if (fund.name === 'Ăn uống') {
      const target = 350000;
      balClass = bal < 0 ? 'negative' : '';
      subLeft = 'Tuần';
      subRight = `/${formatMoney(target)}`;
      barPercent = Math.min(100, Math.max(0, Math.round((bal / target) * 100)));
      if (bal < 0) barClass = 'danger';
    } else if (fund.name === 'Lặt vặt') {
      const target = 150000;
      balClass = bal < 0 ? 'negative' : '';
      subLeft = 'Tuần';
      subRight = `/${formatMoney(target)}`;
      barPercent = Math.min(100, Math.max(0, Math.round((bal / target) * 100)));
      if (bal < 0) barClass = 'danger';
    } else if (fund.name === 'Trả nợ') {
      const paid = Math.max(0, debtTarget - bal);
      balClass = bal > 0 ? 'negative' : 'success';
      subLeft = 'Còn nợ';
      subRight = `Trả ${Math.round((paid / debtTarget) * 100)}%`;
      barPercent = Math.min(100, Math.max(0, Math.round((paid / debtTarget) * 100)));
      barClass = 'success';
    } else if (fund.name === 'Tiết kiệm') {
      const pct = Math.min(100, Math.max(0, Math.round((bal / savingsTarget) * 100)));
      balClass = bal >= savingsTarget ? 'success' : '';
      subLeft = 'Mục tiêu';
      subRight = `${formatMoney(savingsTarget)} (${pct}%)`;
      barPercent = pct;
      barClass = bal >= savingsTarget ? 'success' : '';
    }

    card.innerHTML = `
      <div class="fund-card-top">
        <div class="fund-name-wrap">
          <span class="fund-icon-box">${getFundSvg(fund.name)}</span>
          <span>${escapeHtml(fund.name)}</span>
        </div>
        <button type="button" class="fund-edit-icon-btn" onclick="handleEditFundBalance(${fund.id}, '${escapeHtml(fund.name)}', ${bal})" title="Sửa số dư">
          <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 20h9"></path>
            <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z"></path>
          </svg>
        </button>
      </div>
      <div class="fund-balance ${balClass}">${formatMoney(bal)}</div>
      <div class="mini-bar-bg">
        <div class="mini-bar-fill ${barClass}" style="width: ${barPercent}%;"></div>
      </div>
      <div class="fund-sub-row">
        <span>${subLeft}</span>
        <span>${subRight}</span>
      </div>
    `;
    fundsList.appendChild(card);
  });
}

function handleEditFundBalance(fundId, fundName, currentBalance) {
  showModal({
    title: `Sửa hủ ${fundName}`,
    desc: `Nhập số tiền mới cho hủ ${fundName}:`,
    defaultValue: currentBalance,
    placeholder: 'VD: 350k, 3tr',
    onConfirm: async (val) => {
      try {
        const res = await fetch(`/api/finance/funds/${fundId}/balance`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chatId: myChatId, balance: val.trim() })
        });
        const result = await res.json();
        if (result.success) {
          closeModal();
          showToast(`Đã cập nhật hủ ${fundName}`);
          loadFinanceOverview();
        } else {
          showModalError(result.error || 'Không thể cập nhật');
        }
      } catch (err) {
        showModalError('Lỗi kết nối');
      }
    }
  });
}

function handleEditTotalBalance() {
  const currentTotalText = document.getElementById('total-balance-display').textContent.trim();
  showModal({
    title: 'Sửa tổng tiền',
    desc: 'Nhập tổng tiền hiện có:',
    defaultValue: currentTotalText.replace(/[^\d-]/g, ''),
    placeholder: 'VD: 5tr, 2500000',
    onConfirm: async (val) => {
      try {
        const res = await fetch('/api/finance/total-money', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chatId: myChatId, amount: val.trim() })
        });
        const result = await res.json();
        if (result.success) {
          closeModal();
          showToast('Đã cập nhật tổng tiền');
          loadFinanceOverview();
        } else {
          showModalError(result.error || 'Không thể cập nhật');
        }
      } catch (err) {
        showModalError('Lỗi kết nối');
      }
    }
  });
}

// Chọn loại giao dịch
function selectTransType(type) {
  currentTransType = type;
  const expenseBtn = document.getElementById('type-expense-btn');
  const incomeBtn = document.getElementById('type-income-btn');

  if (type === 'expense') {
    expenseBtn.classList.add('active');
    incomeBtn.classList.remove('active');
  } else {
    expenseBtn.classList.remove('active');
    incomeBtn.classList.add('active');
  }
}

// Chọn nhanh hủ trong form ghi giao dịch
function selectTransFund(fundName) {
  const hiddenInput = document.getElementById('trans-fund-select');
  if (hiddenInput) hiddenInput.value = fundName;

  const pills = document.querySelectorAll('#fund-pill-selector .fund-pill');
  pills.forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.fund === fundName);
  });

  if (fundName === 'Tiết kiệm') {
    selectTransType('income');
  } else {
    selectTransType('expense');
  }
}

function setQuickAmount(val) {
  const input = document.getElementById('trans-amount-input');
  if (input) {
    input.value = val;
    input.focus();
  }
}

// Lưu giao dịch trực tiếp từ Web App (không bật confirm dialog thô)
async function handleAddTransaction() {
  const amountStr = document.getElementById('trans-amount-input').value.trim();
  const fundName = document.getElementById('trans-fund-select').value;
  const description = document.getElementById('trans-desc-input').value.trim();
  const timeStr = document.getElementById('trans-time-input').value.trim();

  if (!amountStr) {
    showToast('Vui lòng nhập số tiền', true);
    return;
  }

  try {
    const res = await fetch('/api/finance/transactions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chatId: myChatId,
        type: currentTransType,
        amount: amountStr,
        fundName,
        description: description || undefined,
        timeStr: timeStr || undefined
      })
    });

    const result = await res.json();
    if (result.success) {
      document.getElementById('trans-amount-input').value = '';
      document.getElementById('trans-desc-input').value = '';
      document.getElementById('trans-time-input').value = '';
      loadFinanceOverview();
      loadTransactions(currentFinanceFilter);
      showToast(`${result.type === 'income' ? '+' : '-'}${formatMoney(result.amount)} (${result.fund_name})`);
    } else {
      showToast(result.error || 'Không thể lưu giao dịch', true);
    }
  } catch (err) {
    showToast('Lỗi kết nối', true);
  }
}

// Tải lịch sử giao dịch
async function loadTransactions(filter = currentFinanceFilter) {
  if (!myChatId) return;
  currentFinanceFilter = filter;

  const filterTabs = document.querySelectorAll('#finance-filter-tabs .chip-btn');
  const filterMap = { all: 0, expense: 1, income: 2, week: 3 };
  filterTabs.forEach((b) => b.classList.remove('active'));
  if (filterTabs[filterMap[filter]]) {
    filterTabs[filterMap[filter]].classList.add('active');
  }

  let url = `/api/finance/transactions?chatId=${myChatId}&limit=50`;
  if (filter === 'expense' || filter === 'income') {
    url += `&type=${filter}`;
  } else if (filter === 'week') {
    url += `&weekOnly=true`;
  }

  try {
    const res = await fetch(url);
    const data = await res.json();
    const listEl = document.getElementById('transactions-list');
    listEl.innerHTML = '';

    if (!Array.isArray(data) || data.length === 0) {
      listEl.innerHTML = `<div class="empty-state">Chưa có giao dịch.</div>`;
      return;
    }

    data.forEach((item) => {
      const isExpense = item.type === 'expense';
      const timeStr = dayjs(item.created_at).format('HH:mm DD/MM');
      const itemEl = document.createElement('div');
      itemEl.className = 'trans-item';

      itemEl.innerHTML = `
        <div class="trans-left">
          <div class="trans-desc">${escapeHtml(item.description)}</div>
          <div class="trans-meta">
            <span class="tag-badge">${escapeHtml(item.fund_name)}</span>
            <span>${timeStr}</span>
          </div>
        </div>
        <div class="trans-right">
          <div class="trans-amount ${item.type}">${isExpense ? '-' : '+'}${formatMoney(item.amount)}</div>
          <button type="button" class="icon-del-btn" onclick="handleDeleteTransaction(${item.id})" title="Xóa">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="3 6 5 6 21 6"></polyline>
              <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
            </svg>
          </button>
        </div>
      `;
      listEl.appendChild(itemEl);
    });
  } catch (err) {
    console.error('Lỗi tải giao dịch:', err);
  }
}

function handleDeleteTransaction(id) {
  showModal({
    title: 'Xóa giao dịch',
    desc: 'Xóa giao dịch này và hoàn lại số dư hủ?',
    mode: 'confirm',
    confirmText: 'Xóa',
    onConfirm: async () => {
      try {
        const res = await fetch(`/api/finance/transactions/${id}?chatId=${myChatId}`, { method: 'DELETE' });
        const result = await res.json();
        closeModal();
        if (result.success) {
          showToast('Đã xóa giao dịch');
          loadFinanceOverview();
          loadTransactions(currentFinanceFilter);
        } else {
          showToast(result.error || 'Thao tác thất bại', true);
        }
      } catch (err) {
        closeModal();
        showToast('Lỗi kết nối', true);
      }
    }
  });
}

// Reset tuần (350k Ăn uống + 150k Lặt vặt, tiến độ về 0, giữ nguyên tổng tiền)
function handleResetWeeklyProgress() {
  showModal({
    title: 'Reset tuần',
    desc: 'Đặt lại tiến độ tuần về 0 đ, hủ Ăn uống về 350.000 đ và Lặt vặt về 150.000 đ.\nTổng tiền giữ nguyên.',
    mode: 'confirm',
    confirmText: 'Reset tuần',
    onConfirm: async () => {
      try {
        const res = await fetch('/api/finance/weekly-reset', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chatId: myChatId })
        });
        const result = await res.json();
        closeModal();
        closeReportModal();
        if (result.success) {
          showToast('Đã reset tuần mới');
          if (result.overview) overviewData = result.overview;
          loadFinanceOverview();
        } else {
          showToast(result.error || 'Thất bại', true);
        }
      } catch (err) {
        closeModal();
        showToast('Lỗi kết nối', true);
      }
    }
  });
}

// Reset tháng (Trả nợ về 3tr, Tiết kiệm về 0/550k, giữ nguyên tổng tiền)
function handleResetMonthlyFunds() {
  showModal({
    title: 'Reset tháng',
    desc: 'Đặt lại hủ Trả nợ về 3.000.000 đ và hủ Tiết kiệm về 0 đ (mục tiêu 550.000 đ).\nTổng tiền giữ nguyên.',
    mode: 'confirm',
    confirmText: 'Reset tháng',
    onConfirm: async () => {
      try {
        const res = await fetch('/api/finance/monthly-reset', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chatId: myChatId })
        });
        const result = await res.json();
        closeModal();
        if (result.success) {
          showToast('Đã reset chu kỳ tháng');
          if (result.overview) overviewData = result.overview;
          loadFinanceOverview();
        } else {
          showToast(result.error || 'Thất bại', true);
        }
      } catch (err) {
        closeModal();
        showToast('Lỗi kết nối', true);
      }
    }
  });
}

// ================= BÁO CÁO TUẦN =================
function handleOpenWeeklyReport() {
  const overlay = document.getElementById('report-modal-overlay');
  if (!overlay) return;
  overlay.style.display = 'flex';
  loadWeeklyReport(-1);
}

function closeReportModal() {
  const overlay = document.getElementById('report-modal-overlay');
  if (overlay) overlay.style.display = 'none';
}

function handleReportOverlayClick(e) {
  if (e.target && e.target.id === 'report-modal-overlay') {
    closeReportModal();
  }
}

async function loadWeeklyReport(offset = -1) {
  if (!myChatId) return;

  const tabPrev = document.getElementById('tab-report-prev');
  const tabCurr = document.getElementById('tab-report-curr');
  if (tabPrev && tabCurr) {
    tabPrev.classList.toggle('active', offset === -1);
    tabCurr.classList.toggle('active', offset !== -1);
  }

  try {
    const res = await fetch(`/api/finance/weekly-report?chatId=${myChatId}&offset=${offset}`);
    const data = await res.json();
    if (!data.success) {
      showToast(data.error || 'Không tải được báo cáo', true);
      return;
    }

    document.getElementById('report-time-range').textContent = `T2 - CN (${data.startDateStr} - ${data.endDateStr})`;
    document.getElementById('report-spent-total').textContent = formatMoney(data.totalSpent);
    document.getElementById('report-spent-spending').textContent = formatMoney(data.foodSpent ?? data.spendingSpent);
    document.getElementById('report-spent-extra').textContent = formatMoney(data.miscSpent ?? data.extraSpent);
    document.getElementById('report-income-savings').textContent = formatMoney(data.savingsIncome);
    document.getElementById('report-debt-paid').textContent = formatMoney(data.debtPaid);

    const txListEl = document.getElementById('report-transactions-list');
    txListEl.innerHTML = '';
    if (!Array.isArray(data.transactions) || data.transactions.length === 0) {
      txListEl.innerHTML = `<div class="empty-state">Không có giao dịch trong tuần này.</div>`;
    } else {
      data.transactions.forEach((tx) => {
        const isExpense = tx.type === 'expense';
        const timeStr = dayjs(tx.created_at).format('HH:mm DD/MM');
        const row = document.createElement('div');
        row.className = 'report-tx-item';
        row.innerHTML = `
          <div>
            <div>${escapeHtml(tx.description)}</div>
            <div class="tx-sub">${escapeHtml(tx.fund_name)} • ${timeStr}</div>
          </div>
          <div class="tx-amount ${tx.type}">${isExpense ? '-' : '+'}${formatMoney(tx.amount)}</div>
        `;
        txListEl.appendChild(row);
      });
    }
  } catch (err) {
    showToast('Lỗi kết nối', true);
  }
}

// ================= MODAL & TOAST =================
let currentModalCallback = null;
let currentModalMode = 'input';

function showModal({ title, desc, defaultValue = '', placeholder = '', mode = 'input', confirmText = 'Lưu', onConfirm }) {
  const overlay = document.getElementById('modal-overlay');
  const titleEl = document.getElementById('modal-title');
  const descEl = document.getElementById('modal-desc');
  const inputWrap = document.getElementById('modal-input-wrapper');
  const inputEl = document.getElementById('modal-input');
  const errorEl = document.getElementById('modal-error');
  const submitBtn = document.getElementById('modal-submit-btn');
  const cancelBtn = document.getElementById('modal-cancel-btn');

  if (!overlay) return;

  currentModalMode = mode;
  currentModalCallback = onConfirm || closeModal;

  titleEl.textContent = title || 'Chỉnh sửa';
  descEl.textContent = desc || '';
  errorEl.style.display = 'none';
  errorEl.textContent = '';
  if (submitBtn) submitBtn.textContent = confirmText;
  if (cancelBtn) cancelBtn.style.display = mode === 'info' ? 'none' : 'inline-flex';

  if (mode === 'input') {
    inputWrap.style.display = 'block';
    inputEl.value = defaultValue;
    inputEl.placeholder = placeholder;
    setTimeout(() => {
      inputEl.focus();
      inputEl.select();
    }, 50);
  } else {
    inputWrap.style.display = 'none';
  }

  overlay.style.display = 'flex';
}

function closeModal() {
  const overlay = document.getElementById('modal-overlay');
  if (overlay) overlay.style.display = 'none';
  currentModalCallback = null;
}

function handleOverlayClick(event) {
  if (event.target && event.target.id === 'modal-overlay') {
    closeModal();
  }
}

function showModalError(msg) {
  const errorEl = document.getElementById('modal-error');
  if (errorEl) {
    errorEl.textContent = msg;
    errorEl.style.display = 'block';
  }
}

async function submitModal() {
  if (currentModalMode === 'input') {
    const inputEl = document.getElementById('modal-input');
    const val = inputEl ? inputEl.value.trim() : '';
    if (!val) {
      showModalError('Vui lòng nhập giá trị');
      return;
    }
    if (typeof currentModalCallback === 'function') {
      await currentModalCallback(val);
    }
  } else {
    if (typeof currentModalCallback === 'function') {
      await currentModalCallback();
    }
  }
}

function showToast(message, isError = false) {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `toast-item ${isError ? 'error' : ''}`;
  toast.textContent = message;
  container.appendChild(toast);

  setTimeout(() => {
    toast.style.transition = 'opacity 0.25s, transform 0.25s';
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(-8px)';
    setTimeout(() => {
      if (toast.parentNode) toast.parentNode.removeChild(toast);
    }, 250);
  }, 2600);
}

function escapeHtml(text) {
  if (!text) return '';
  return text.toString()
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

window.addEventListener('keydown', (e) => {
  const overlay = document.getElementById('modal-overlay');
  const reportOverlay = document.getElementById('report-modal-overlay');

  if (e.key === 'Escape') {
    if (overlay && overlay.style.display !== 'none') closeModal();
    if (reportOverlay && reportOverlay.style.display !== 'none') closeReportModal();
  } else if (e.key === 'Enter' && overlay && overlay.style.display !== 'none') {
    const inputEl = document.getElementById('modal-input');
    if (currentModalMode !== 'input' || document.activeElement === inputEl) {
      e.preventDefault();
      submitModal();
    }
  }
});
