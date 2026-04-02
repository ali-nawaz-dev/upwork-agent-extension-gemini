// background.js — Upwork AI Agent

// ─── Message router ───────────────────────────────────────────────
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'RUN_NOW') {
    runAgentCycle().then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg.type === 'ENABLE_AGENT') {
    setupAlarm();
    addLog('info', 'Agent enabled — auto-scanning active');
  }
  if (msg.type === 'DISABLE_AGENT') {
    chrome.alarms.clear('upworkScan');
    addLog('warn', 'Agent paused');
  }
  if (msg.type === 'UPDATE_ALARM') {
    setupAlarm(msg.interval);
  }
});

// ─── Alarm setup ─────────────────────────────────────────────────
function setupAlarm(intervalMinutes) {
  chrome.storage.local.get(['scanInterval', 'autoEnabled'], (data) => {
    const interval = intervalMinutes || data.scanInterval || 30;
    chrome.alarms.clear('upworkScan', () => {
      if (data.autoEnabled) {
        chrome.alarms.create('upworkScan', { periodInMinutes: interval });
        addLog('info', `Alarm set — scanning every ${interval} min`);
      }
    });
  });
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'upworkScan') runAgentCycle();
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get('autoEnabled', (data) => {
    if (data.autoEnabled) setupAlarm();
  });
});

// ─── Main agent cycle ─────────────────────────────────────────────
async function runAgentCycle() {
  addLog('info', 'Starting scan cycle...');
  const settings = await getSettings();

  if (!settings.apiKey) {
    addLog('error', 'No Gemini API key — open Settings tab to configure');
    return;
  }
  if (!settings.keywords || settings.keywords.length === 0) {
    addLog('warn', 'No keywords set — add skills in Settings tab');
    return;
  }

  // Check connects balance
  const connectsBalance = await getStoredConnects();
  if (connectsBalance !== null && connectsBalance < 2) {
    addLog('error', `Out of connects (${connectsBalance})`);
    await sendLowConnectsNotification(settings);
    addActivity({ type: 'alert', title: 'Out of connects!', meta: `Balance: ${connectsBalance}` });
    return;
  }

  // Find or open Upwork search tab
  const searchUrl = buildSearchUrl(settings.keywords);
  const tab = await getOrOpenUpworkTab(searchUrl);

  if (!tab) {
    addLog('error', 'Could not open Upwork tab');
    return;
  }

  // Wait for page to fully load
  await waitForTabLoad(tab.id);
  await sleep(2500); // extra wait for React to render job cards

  // Ask content script to scrape the page
  addLog('info', 'Scraping job listings from page...');
  const scrapeResult = await scrapeTabJobs(tab.id);

  if (!scrapeResult || !scrapeResult.jobs) {
    addLog('error', 'Scrape returned no data — are you on a job search page?');
    return;
  }

  const { jobs, connects } = scrapeResult;
  addLog('info', `Scraped ${jobs.length} jobs from: ${scrapeResult.url}`);

  // Save connects if found
  if (connects !== null && connects !== undefined) {
    chrome.storage.local.set({ connects });
    addLog('info', `Connects balance: ${connects}`);
  }

  if (!jobs.length) {
    addLog('warn', 'No job cards found on page. Make sure you are on the Upwork job search page and logged in.');
    return;
  }

  // Increment scanned count
  chrome.storage.local.get('statScanned', (data) => {
    chrome.storage.local.set({ statScanned: (data.statScanned || 0) + jobs.length });
  });

  const seenIds = await getSeenJobIds();
  let applied = 0;

  for (const job of jobs.slice(0, 15)) {
    if (seenIds.includes(job.id)) {
      addLog('info', `Already seen: "${job.title.slice(0, 35)}..."`);
      continue;
    }

    if (job.connectsRequired > settings.maxConnects) {
      addLog('warn', `Skipped "${job.title.slice(0, 40)}" — ${job.connectsRequired} connects needed`);
      addActivity({ type: 'skip', title: job.title, meta: `${job.connectsRequired} connects > limit ${settings.maxConnects}` });
      markJobSeen(job.id);
      continue;
    }

    const { score, reason } = await evaluateJobFit(job, settings);
    addLog('info', `"${job.title.slice(0, 35)}..." scored ${score}/100 — ${reason}`);

    if (score >= settings.minScore) {
      const proposal = await generateProposal(job, settings);
      if (proposal) {
        addLog('success', `Matched! Queuing proposal for "${job.title.slice(0, 35)}..."`);
        addActivity({ type: 'sent', title: job.title, meta: `Score: ${score}/100 · ${job.connectsRequired} connects` });

        // Open job page and inject proposal overlay
        chrome.tabs.create({ url: job.url, active: true }, (newTab) => {
          // Store proposal, content.js on the new tab will pick it up
          chrome.storage.local.set({
            pendingProposal: { url: job.url, proposal, title: job.title }
          });
          // Also send message directly after tab loads
          setTimeout(() => {
            chrome.tabs.sendMessage(newTab.id, {
              type: 'SHOW_PROPOSAL',
              proposal,
              title: job.title
            });
          }, 3000);
        });

        chrome.storage.local.get('statApplied', (d) => {
          chrome.storage.local.set({ statApplied: (d.statApplied || 0) + 1 });
        });

        applied++;
      }
    } else {
      addActivity({ type: 'skip', title: job.title, meta: `Score: ${score}/100 · ${reason}` });
    }

    markJobSeen(job.id);
    await sleep(2000);
  }

  addLog('success', `Cycle complete — ${applied} proposals ready`);
}

// ─── Tab helpers ──────────────────────────────────────────────────
function buildSearchUrl(keywords) {
  const q = encodeURIComponent(keywords.join(' '));
  return `https://www.upwork.com/nx/search/jobs/?q=${q}&sort=recency`;
}

async function getOrOpenUpworkTab(searchUrl) {
  return new Promise(resolve => {
    // First look for any existing Upwork search tab
    chrome.tabs.query({ url: 'https://www.upwork.com/nx/search/jobs/*' }, (tabs) => {
      if (tabs.length > 0) {
        // Navigate existing tab to fresh search
        chrome.tabs.update(tabs[0].id, { url: searchUrl }, (tab) => resolve(tab));
      } else {
        // Open new tab
        chrome.tabs.create({ url: searchUrl, active: false }, (tab) => resolve(tab));
      }
    });
  });
}

async function waitForTabLoad(tabId, timeout = 15000) {
  return new Promise(resolve => {
    const start = Date.now();
    function check() {
      chrome.tabs.get(tabId, (tab) => {
        if (!tab || Date.now() - start > timeout) return resolve();
        if (tab.status === 'complete') return resolve();
        setTimeout(check, 500);
      });
    }
    check();
  });
}

async function scrapeTabJobs(tabId) {
  return new Promise(resolve => {
    chrome.tabs.sendMessage(tabId, { type: 'SCRAPE_JOBS' }, (response) => {
      if (chrome.runtime.lastError) {
        addLog('error', `Content script error: ${chrome.runtime.lastError.message}`);
        resolve(null);
      } else {
        resolve(response);
      }
    });
  });
}

// ─── Seen jobs dedup ──────────────────────────────────────────────
async function getSeenJobIds() {
  return new Promise(resolve => {
    chrome.storage.local.get('seenJobIds', (data) => resolve(data.seenJobIds || []));
  });
}

function markJobSeen(id) {
  chrome.storage.local.get('seenJobIds', (data) => {
    const ids = data.seenJobIds || [];
    ids.push(id);
    if (ids.length > 500) ids.splice(0, ids.length - 500);
    chrome.storage.local.set({ seenJobIds: ids });
  });
}

// ─── Gemini API helper ────────────────────────────────────────────
async function callGemini(apiKey, systemPrompt, userPrompt, maxTokens = 256) {
  const model = 'gemini-2.5-flash-lite-preview-06-17';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      generationConfig: { maxOutputTokens: maxTokens, temperature: 0.4 }
    })
  });

  const data = await response.json();
  if (data.error) throw new Error(data.error.message);
  return data.candidates?.[0]?.content?.parts?.[0]?.text || '';
}

// ─── AI: Score job fit ────────────────────────────────────────────
async function evaluateJobFit(job, settings) {
  try {
    const text = await callGemini(
      settings.apiKey,
      'You are a freelancer job matcher. Respond ONLY with raw JSON: {"score":85,"reason":"short reason"}. No markdown, no backticks.',
      `My skills: ${settings.keywords.join(', ')}
Job: ${job.title}
Description: ${job.desc.slice(0, 500)}
Skills: ${job.skills.join(', ')}
Budget: ${job.budget}
Score 0-100.`,
      120
    );
    const clean = text.replace(/```json|```/g, '').trim();
    const parsed = JSON.parse(clean);
    return { score: parsed.score || 50, reason: parsed.reason || '' };
  } catch (err) {
    addLog('warn', `AI eval error: ${err.message}`);
    return { score: 50, reason: 'eval error' };
  }
}

// ─── AI: Generate proposal ────────────────────────────────────────
async function generateProposal(job, settings) {
  try {
    const template = settings.proposalTemplate || 'Hi, I am a skilled professional interested in this project.';
    return await callGemini(
      settings.apiKey,
      'Write a concise Upwork proposal under 150 words. Be specific, reference the job directly. Just the body — no subject line.',
      `Template: ${template}
Job: ${job.title}
Description: ${job.desc.slice(0, 600)}
Budget: ${job.budget}
Skills: ${job.skills.join(', ')}
My skills: ${settings.keywords.join(', ')}`,
      500
    );
  } catch (err) {
    addLog('error', `Proposal error: ${err.message}`);
    return null;
  }
}

// ─── Notification ─────────────────────────────────────────────────
async function sendLowConnectsNotification(settings) {
  chrome.notifications.create('lowConnects', {
    type: 'basic',
    iconUrl: 'icons/icon48.png',
    title: 'Upwork Agent — Out of Connects',
    message: 'Your connects are depleted. Top up on Upwork to continue.',
    priority: 2
  });
  if (settings.notifEmail) addLog('info', `Notification → ${settings.notifEmail}`);
}

// ─── Helpers ─────────────────────────────────────────────────────
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function getSettings() {
  return new Promise(resolve => {
    chrome.storage.local.get([
      'keywords', 'apiKey', 'notifEmail', 'maxConnects',
      'minScore', 'proposalTemplate', 'scanInterval'
    ], (data) => resolve({
      keywords: data.keywords || [],
      apiKey: data.apiKey || '',
      notifEmail: data.notifEmail || '',
      maxConnects: data.maxConnects || 6,
      minScore: data.minScore || 70,
      proposalTemplate: data.proposalTemplate || '',
      scanInterval: data.scanInterval || 30
    }));
  });
}

async function getStoredConnects() {
  return new Promise(resolve => {
    chrome.storage.local.get('connects', (data) => resolve(data.connects ?? null));
  });
}

function addLog(level, msg) {
  const time = new Date().toTimeString().slice(0, 5);
  chrome.storage.local.get('agentLogs', (data) => {
    const logs = data.agentLogs || [];
    logs.push({ level, msg, time });
    if (logs.length > 200) logs.shift();
    chrome.storage.local.set({ agentLogs: logs });
  });
}

function addActivity(item) {
  chrome.storage.local.get('activityLog', (data) => {
    const log = data.activityLog || [];
    const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    log.push({ ...item, meta: `${item.meta} · ${time}` });
    if (log.length > 50) log.shift();
    chrome.storage.local.set({ activityLog: log });
  });
}
