// popup.js — UI logic for Upwork AI Agent extension

let keywords = [];

// ─── Tab switching ───────────────────────────────────────────────
document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
    tab.classList.add('active');
    document.getElementById('tab-' + tab.dataset.tab).classList.add('active');
  });
});

// ─── Load saved settings ─────────────────────────────────────────
chrome.storage.local.get([
  'keywords', 'apiKey', 'notifEmail', 'maxConnects', 'minScore',
  'proposalTemplate', 'scanInterval', 'autoEnabled',
  'statScanned', 'statApplied', 'connects', 'activityLog', 'agentLogs'
], (data) => {
  keywords = data.keywords || [];
  renderTags();

  if (data.apiKey) document.getElementById('apiKey').value = data.apiKey;
  if (data.notifEmail) document.getElementById('notifEmail').value = data.notifEmail;
  if (data.maxConnects) document.getElementById('maxConnects').value = data.maxConnects;
  if (data.minScore) document.getElementById('minScore').value = data.minScore;
  if (data.proposalTemplate) document.getElementById('proposalTemplate').value = data.proposalTemplate;
  if (data.scanInterval) document.getElementById('scanInterval').value = data.scanInterval;

  document.getElementById('statScanned').textContent = data.statScanned || 0;
  document.getElementById('statApplied').textContent = data.statApplied || 0;
  document.getElementById('statConnects').textContent = data.connects !== undefined ? data.connects : '—';

  const toggle = document.getElementById('autoToggle');
  toggle.checked = !!data.autoEnabled;
  updateStatusPill(!!data.autoEnabled);

  if (data.activityLog && data.activityLog.length) renderActivity(data.activityLog);
  if (data.agentLogs && data.agentLogs.length) renderLogs(data.agentLogs);
});

// ─── Tag input ───────────────────────────────────────────────────
function renderTags() {
  const wrap = document.getElementById('tagsWrap');
  wrap.querySelectorAll('.tag-chip').forEach(el => el.remove());
  keywords.forEach((kw, i) => {
    const chip = document.createElement('div');
    chip.className = 'tag-chip';
    chip.innerHTML = `${kw}<button data-i="${i}">&times;</button>`;
    chip.querySelector('button').addEventListener('click', () => {
      keywords.splice(i, 1);
      renderTags();
    });
    wrap.insertBefore(chip, document.getElementById('keywordInput'));
  });
}

document.getElementById('keywordInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    const val = e.target.value.trim();
    if (val && !keywords.includes(val)) {
      keywords.push(val);
      renderTags();
    }
    e.target.value = '';
  }
});

document.getElementById('tagsWrap').addEventListener('click', () => {
  document.getElementById('keywordInput').focus();
});

// ─── Save settings ───────────────────────────────────────────────
document.getElementById('saveBtn').addEventListener('click', () => {
  const settings = {
    keywords,
    apiKey: document.getElementById('apiKey').value.trim(),
    notifEmail: document.getElementById('notifEmail').value.trim(),
    maxConnects: parseInt(document.getElementById('maxConnects').value) || 6,
    minScore: parseInt(document.getElementById('minScore').value) || 70,
    proposalTemplate: document.getElementById('proposalTemplate').value.trim(),
    scanInterval: parseInt(document.getElementById('scanInterval').value) || 30,
  };

  chrome.storage.local.set(settings, () => {
    chrome.runtime.sendMessage({ type: 'UPDATE_ALARM', interval: settings.scanInterval });
    const btn = document.getElementById('saveBtn');
    btn.textContent = 'Saved!';
    setTimeout(() => btn.textContent = 'Save settings', 1500);
  });
});

// ─── Auto toggle ─────────────────────────────────────────────────
document.getElementById('autoToggle').addEventListener('change', (e) => {
  const enabled = e.target.checked;
  chrome.storage.local.set({ autoEnabled: enabled });
  chrome.runtime.sendMessage({ type: enabled ? 'ENABLE_AGENT' : 'DISABLE_AGENT' });
  updateStatusPill(enabled);
});

function updateStatusPill(active) {
  const pill = document.getElementById('statusPill');
  const text = document.getElementById('statusText');
  const sub = document.getElementById('toggleSub');
  if (active) {
    pill.classList.add('active');
    text.textContent = 'running';
    sub.textContent = 'Agent is scanning jobs';
  } else {
    pill.classList.remove('active');
    text.textContent = 'idle';
    sub.textContent = 'Agent is paused';
  }
}

// ─── Run now ─────────────────────────────────────────────────────
document.getElementById('runNowBtn').addEventListener('click', () => {
  const btn = document.getElementById('runNowBtn');
  btn.textContent = 'Scanning...';
  btn.disabled = true;
  chrome.runtime.sendMessage({ type: 'RUN_NOW' }, () => {
    setTimeout(() => {
      btn.textContent = 'Run scan now';
      btn.disabled = false;
      reloadStats();
    }, 3000);
  });
});

// ─── Reload stats from storage ───────────────────────────────────
function reloadStats() {
  chrome.storage.local.get(['statScanned', 'statApplied', 'connects', 'activityLog', 'agentLogs'], (data) => {
    document.getElementById('statScanned').textContent = data.statScanned || 0;
    document.getElementById('statApplied').textContent = data.statApplied || 0;
    document.getElementById('statConnects').textContent = data.connects !== undefined ? data.connects : '—';
    if (data.activityLog) renderActivity(data.activityLog);
    if (data.agentLogs) renderLogs(data.agentLogs);
  });
}

// ─── Render activity feed ─────────────────────────────────────────
function renderActivity(log) {
  const list = document.getElementById('activityList');
  if (!log || !log.length) return;
  list.innerHTML = '';
  [...log].reverse().slice(0, 8).forEach(item => {
    const typeMap = {
      sent: { icon: '✓', label: 'Applied' },
      skip: { icon: '—', label: 'Skipped' },
      alert: { icon: '!', label: 'Alert' }
    };
    const t = typeMap[item.type] || typeMap.skip;
    list.innerHTML += `
      <div class="activity-item">
        <div class="activity-icon ${item.type}">${t.icon}</div>
        <div class="activity-body">
          <div class="activity-title">${item.title}</div>
          <div class="activity-meta">${item.meta}</div>
        </div>
        <div class="badge ${item.type}">${t.label}</div>
      </div>`;
  });
}

// ─── Render logs ──────────────────────────────────────────────────
function renderLogs(logs) {
  const container = document.getElementById('logContainer');
  container.innerHTML = '';
  [...logs].reverse().forEach(log => {
    container.innerHTML += `
      <div class="log-line ${log.level}">
        <span class="log-time">${log.time}</span>
        <span class="log-msg">${log.msg}</span>
      </div>`;
  });
}

document.getElementById('clearLogsBtn').addEventListener('click', () => {
  chrome.storage.local.set({ agentLogs: [] });
  document.getElementById('logContainer').innerHTML =
    '<div class="log-line info"><span class="log-time">--:--</span><span class="log-msg">Logs cleared</span></div>';
});

// Poll for updates every 5 seconds while popup is open
setInterval(reloadStats, 5000);
