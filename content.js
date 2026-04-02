// content.js — runs on Upwork pages

// ─── 1. SCRAPE JOBS when background requests it ──────────────────
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'SCRAPE_JOBS') {
    const result = scrapeJobs();
    sendResponse(result);
    return true;
  }
  if (msg.type === 'SHOW_PROPOSAL') {
    injectProposalHelper(msg.proposal, msg.title);
  }
});

// ─── 2. SMART JOB SCRAPER ────────────────────────────────────────
// Instead of hardcoded class names (which Upwork changes constantly),
// we find job cards by their structural characteristics:
// - Contains a link with /jobs/ in the href
// - Has meaningful text content (title + description)
function scrapeJobs() {
  const jobs = [];
  const seenUrls = new Set();

  // Strategy 1: find all /jobs/ links, then walk up to the card container
  const jobLinks = Array.from(document.querySelectorAll('a[href*="/jobs/"]'));

  jobLinks.forEach(link => {
    const href = link.href;
    // Only job detail links (not search/category pages)
    if (!href.match(/\/jobs\/~[a-z0-9]+/i) && !href.match(/\/jobs\/[0-9]+/)) return;
    if (seenUrls.has(href)) return;
    seenUrls.add(href);

    // Walk up the DOM to find the job card container
    // Upwork job cards are typically 2-5 levels above the title link
    const card = findJobCard(link);
    if (!card) return;

    const job = extractJobFromCard(card, href);
    if (job.title) jobs.push(job);
  });

  // Strategy 2: fallback — find article/section/div elements that look like job cards
  if (jobs.length === 0) {
    const candidates = document.querySelectorAll('article, section, [class*="job"], [class*="Job"], [data-test*="job"], [data-test*="Job"]');
    candidates.forEach(card => {
      const link = card.querySelector('a[href*="/jobs/"]');
      if (!link) return;
      const href = link.href;
      if (seenUrls.has(href)) return;
      seenUrls.add(href);
      const job = extractJobFromCard(card, href);
      if (job.title) jobs.push(job);
    });
  }

  // Read connects balance from the page
  const connects = readConnects();

  return { jobs, connects, url: window.location.href, count: jobs.length };
}

// Walk up DOM to find the outermost job card container
function findJobCard(linkEl) {
  let el = linkEl.parentElement;
  let best = linkEl.parentElement;
  let depth = 0;

  while (el && depth < 8) {
    const text = el.innerText || '';
    // Good card: has both a title-length string and description-length string
    if (text.length > 100 && text.length < 5000) {
      best = el;
    }
    // Stop at obvious layout containers
    if (el.tagName === 'MAIN' || el.tagName === 'BODY' ||
        el.id === 'main' || el.classList.contains('container')) break;
    el = el.parentElement;
    depth++;
  }
  return best;
}

// Extract job data from a card element
function extractJobFromCard(card, url) {
  const text = card.innerText || '';
  const lines = text.split('\n').map(l => l.trim()).filter(l => l.length > 2);

  // Title: usually the first meaningful line, or the link text
  const linkEl = card.querySelector(`a[href="${url}"], a[href*="/jobs/"]`);
  let title = linkEl?.innerText?.trim() || '';

  // If link text is too short, use the first long-ish line
  if (title.length < 10) {
    title = lines.find(l => l.length > 15 && l.length < 200) || '';
  }

  // Description: longest text block that isn't a label
  const descEl = findDescriptionElement(card);
  const desc = descEl?.innerText?.trim() || lines.slice(1, 6).join(' ');

  // Budget: look for $ signs or "Fixed" / "Hourly"
  const budgetEl = card.querySelector('[class*="budget"], [class*="Budget"], [class*="price"], [class*="rate"]');
  let budget = budgetEl?.innerText?.trim() || '';
  if (!budget) {
    const budgetLine = lines.find(l => l.includes('$') || l.toLowerCase().includes('fixed') || l.toLowerCase().includes('hourly'));
    budget = budgetLine || 'Not specified';
  }

  // Skills: look for skill/tag badges
  const skillEls = card.querySelectorAll('[class*="skill"], [class*="Skill"], [class*="tag"], [class*="Tag"], [class*="badge"], [class*="Badge"]');
  const skills = Array.from(skillEls)
    .map(el => el.innerText.trim())
    .filter(s => s.length > 1 && s.length < 50);

  // Connects required: look for "Connects: N" pattern in text
  const connectsMatch = text.match(/connects[:\s]+(\d+)/i);
  const connectsRequired = connectsMatch ? parseInt(connectsMatch[1]) : 6;

  // Posted time
  const timeEl = card.querySelector('time, [class*="posted"], [class*="time"], [datetime]');
  const postedTime = timeEl?.innerText?.trim() || timeEl?.getAttribute('datetime') || '';

  // Job ID from URL
  const idMatch = url.match(/~([a-z0-9]+)/i) || url.match(/\/jobs\/(\d+)/);
  const id = idMatch ? idMatch[1] : url.split('/').filter(Boolean).pop();

  return { id, title, url, desc: desc.slice(0, 600), budget, skills, connectsRequired, postedTime };
}

// Find the element most likely to contain the job description
function findDescriptionElement(card) {
  // Upwork usually wraps description in a p or div with class containing "description" or "summary"
  const byClass = card.querySelector('[class*="description"], [class*="Description"], [class*="summary"], [class*="Summary"], [data-test*="description"]');
  if (byClass) return byClass;

  // Fallback: find the longest <p> element inside the card
  const paras = Array.from(card.querySelectorAll('p, [class*="text"], [class*="Text"]'));
  if (!paras.length) return null;
  return paras.reduce((a, b) => (b.innerText?.length || 0) > (a.innerText?.length || 0) ? b : a, paras[0]);
}

// Read connects balance from Upwork nav
function readConnects() {
  // Try many possible selectors for the connects counter
  const selectors = [
    '[data-test="connects-amount"]',
    '[class*="connects"] [class*="amount"]',
    '[class*="connects"] [class*="count"]',
    '[class*="Connects"] span',
    'nav [class*="connects"]',
    '[aria-label*="connects"]',
    '[title*="connects"]',
  ];

  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el) {
      const num = parseInt(el.innerText.match(/\d+/)?.[0]);
      if (!isNaN(num)) return num;
    }
  }

  // Last resort: scan all nav text for "N Connects" pattern
  const navText = document.querySelector('nav, header')?.innerText || '';
  const match = navText.match(/(\d+)\s*connects/i);
  return match ? parseInt(match[1]) : null;
}

// ─── 3. PROPOSAL OVERLAY ─────────────────────────────────────────
function injectProposalHelper(proposal, jobTitle) {
  // Remove any existing overlay
  document.getElementById('upwork-agent-helper')?.remove();

  const overlay = document.createElement('div');
  overlay.id = 'upwork-agent-helper';
  overlay.style.cssText = `
    position: fixed; bottom: 24px; right: 24px; width: 360px;
    background: #18181c; border: 1px solid rgba(110,231,183,0.35);
    border-radius: 14px; padding: 16px; z-index: 2147483647;
    font-family: -apple-system, BlinkMacSystemFont, sans-serif;
    box-shadow: 0 12px 40px rgba(0,0,0,0.5); color: #f0f0f0;
  `;

  overlay.innerHTML = `
    <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px;">
      <div style="width:7px;height:7px;background:#6EE7B7;border-radius:50%;flex-shrink:0;"></div>
      <span style="font-size:12px;font-weight:600;color:#6EE7B7;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
        AI Proposal Ready
      </span>
      <button id="ua-close" style="background:none;border:none;color:#666;cursor:pointer;font-size:20px;line-height:1;padding:0;">×</button>
    </div>
    ${jobTitle ? `<div style="font-size:11px;color:#888;margin-bottom:8px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${jobTitle}</div>` : ''}
    <textarea id="ua-proposal" style="
      width:100%;height:130px;background:#0f0f11;
      border:1px solid rgba(255,255,255,0.1);border-radius:8px;
      color:#f0f0f0;font-size:12px;padding:10px;resize:none;
      outline:none;line-height:1.6;font-family:inherit;box-sizing:border-box;
    ">${escapeHtml(proposal)}</textarea>
    <div style="display:flex;gap:8px;margin-top:10px;">
      <button id="ua-copy" style="flex:1;padding:8px;background:rgba(110,231,183,0.08);
        border:1px solid rgba(110,231,183,0.25);border-radius:8px;
        color:#6EE7B7;font-size:12px;font-weight:600;cursor:pointer;">
        Copy
      </button>
      <button id="ua-paste" style="flex:1;padding:8px;background:#6EE7B7;border:none;
        border-radius:8px;color:#0a1a12;font-size:12px;font-weight:600;cursor:pointer;">
        Paste to form
      </button>
    </div>
    <div id="ua-status" style="font-size:11px;color:#888;margin-top:8px;text-align:center;min-height:16px;"></div>
  `;

  document.body.appendChild(overlay);

  document.getElementById('ua-close').onclick = () => overlay.remove();

  document.getElementById('ua-copy').onclick = () => {
    const text = document.getElementById('ua-proposal').value;
    navigator.clipboard.writeText(text).then(() => {
      setStatus('Copied to clipboard!');
    });
  };

  document.getElementById('ua-paste').onclick = () => {
    const text = document.getElementById('ua-proposal').value;
    const pasted = tryPasteToForm(text);
    if (pasted) {
      setStatus('Pasted into cover letter field!');
      setTimeout(() => overlay.remove(), 2000);
    } else {
      navigator.clipboard.writeText(text);
      setStatus('Field not found — copied to clipboard instead');
    }
  };

  function setStatus(msg) {
    const el = document.getElementById('ua-status');
    if (el) el.textContent = msg;
  }
}

// Try to find and fill Upwork's cover letter textarea
function tryPasteToForm(text) {
  // Upwork's cover letter field — multiple possible selectors
  const selectors = [
    'textarea[name="coverLetter"]',
    'textarea[id*="cover"]',
    'textarea[id*="Cover"]',
    'textarea[placeholder*="cover"]',
    'textarea[placeholder*="Cover"]',
    'textarea[placeholder*="introduce"]',
    'textarea[aria-label*="cover"]',
    'textarea[aria-label*="Cover"]',
    '[data-test="cover-letter"] textarea',
    '[class*="coverLetter"] textarea',
    '[class*="cover-letter"] textarea',
  ];

  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el) {
      fillTextarea(el, text);
      return true;
    }
  }

  // Fallback: find the largest textarea on the page
  const textareas = Array.from(document.querySelectorAll('textarea'));
  if (textareas.length) {
    const biggest = textareas.reduce((a, b) =>
      (b.offsetHeight || 0) > (a.offsetHeight || 0) ? b : a, textareas[0]);
    fillTextarea(biggest, text);
    return true;
  }

  return false;
}

// Fill a textarea in a React-compatible way
function fillTextarea(el, text) {
  el.focus();
  el.select();
  // Trigger React's synthetic onChange
  const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
  nativeSetter.call(el, text);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function escapeHtml(str) {
  return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// ─── 4. REPORT CONNECTS BALANCE ON PAGE LOAD ─────────────────────
function reportConnects() {
  const balance = readConnects();
  if (balance !== null) {
    chrome.storage.local.set({ connects: balance });
  }
}

reportConnects();

// Re-check after React renders (Upwork is a SPA)
setTimeout(reportConnects, 2000);
setTimeout(reportConnects, 5000);

// Watch for pending proposal to show
chrome.storage.local.get('pendingProposal', (data) => {
  if (!data.pendingProposal) return;
  const { url, proposal, title } = data.pendingProposal;
  // Only show on the matching job page
  if (window.location.href.includes(url.split('/').pop())) {
    chrome.storage.local.remove('pendingProposal');
    setTimeout(() => injectProposalHelper(proposal, title), 1500);
  }
});
