const SCRIPT_URL = "https://script.google.com/macros/s/AKfycbyJMVw4HortdskOjUKFZ4sY-dmzrkVqdGWOjWGqYKXlqPN12H35E97jUYDfRnj7m2lj/exec";
const GIPHY_API_KEY = "3N3VPi3QqCKZOwSBO6Tn7vjJvgSLLxck";
let gifSearchTimer;
let allPosts = JSON.parse(localStorage.getItem("gb_cache") || "[]");
let linkPreviewCache = JSON.parse(localStorage.getItem("gb_link_preview_cache") || "{}");
const linkPreviewFetchesInFlight = new Set();
let incomingPostsCache = null; 
let allBios = {}, allAvatars = {};
let postsToShow = 10;
let filterType = null, filterVal = null;
let lastPostCount = allPosts.length;
let newPostCount = 0;
let isInfiniteScrollLoading = false;
let scrollTimeout;
let searchDebounceTimer;
let _isPollRunning = false;
let _sidebarCacheRef = null;
function debouncedRender() {
  clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(render, 300);
}
let activeCropperInstance = null;
let processedBase64Images = [];
let chosenFilterStyleName = "normal";

let selfieSegmentationModelInstance = null;
let selfieSegmentationLoadPromise = null;
const MEDIAPIPE_BASE = "https://cdn.jsdelivr.net/npm/@mediapipe/selfie_segmentation@0.1.1675465747";

let pendingDeepLinkPost = parseInt(new URLSearchParams(location.search).get('post'), 10) || null;
let lastFeedSignature = "";
let feedVersion = ""; // server's change tag; lets polls skip downloading an unchanged feed
let authToken = localStorage.getItem("gb_token") || "";
let currentMe = JSON.parse(localStorage.getItem("gb_me") || "null"); // { name, role }
let joinRequests = [];
let lastNotifiedMentionTime = "";
const ACTIVITY_WINDOW_DAYS = 30;

const filterMatrixConfigurations = {
  normal: 'none',
  film1982: 'none',
  cyberpunk: 'hue-rotate(140deg) saturate(1.8) contrast(1.3) brightness(0.9)',
  vhs90s: 'contrast(1.1) saturate(1.3) brightness(1.05)',
  technopunk: 'none',
  anseladams: 'none',
  aiportrait: 'none'
};

window.onload = () => {
  if (authToken && currentMe) enterApp(); else showAuthScreen();
  window.addEventListener('scroll', handleWindowScroll, { passive: true });
  setInterval(() => { if (!document.hidden) pollForUpdates(); }, 30000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pollForUpdates(); });
  setupReplyEnterKey();
  setupCarouselSwipe();
  setupMentionAutocomplete();
  document.addEventListener('click', (e) => {
    const panel = document.getElementById('mentionsPanel');
    if (panel.classList.contains('show') && !panel.contains(e.target) && !document.getElementById('navBell').contains(e.target)) panel.classList.remove('show');
  });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
};

// Loaded on demand: only people who pick the AI Portrait filter pay for the download
function loadSelfieSegmentation() {
  if (selfieSegmentationLoadPromise) return selfieSegmentationLoadPromise;
  selfieSegmentationLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = `${MEDIAPIPE_BASE}/selfie_segmentation.js`;
    script.crossOrigin = 'anonymous';
    script.onload = () => {
      selfieSegmentationModelInstance = new SelfieSegmentation({ locateFile: (file) => `${MEDIAPIPE_BASE}/${file}` });
      // 0 = the square 256×256 "general" model; 1 (landscape, 144×256) gave blocky, stair-stepped edges on square photos
      selfieSegmentationModelInstance.setOptions({ modelSelection: 0 });
      resolve(selfieSegmentationModelInstance);
    };
    script.onerror = () => { selfieSegmentationLoadPromise = null; reject(new Error('MediaPipe failed to load')); };
    document.head.appendChild(script);
  });
  return selfieSegmentationLoadPromise;
}

function initiateCropper(event) {
  const file = event.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = function(e) {
    const targetImg = document.getElementById('cropTargetImage');
    targetImg.src = e.target.result;
    
    chosenFilterStyleName = "normal";
    const container = document.getElementById('cropWorkspaceContainer');
    container.className = "crop-workspace f-normal";
    
    const elements = document.querySelectorAll('.filter-option');
    elements.forEach(el => el.classList.remove('active'));
    if(elements[0]) elements[0].classList.add('active');

    document.querySelectorAll('.filter-preview-box').forEach(box => {
       // Some previews (Technopunk) layer a colour gradient over the photo
       box.style.backgroundImage = (box.dataset.overlay ? box.dataset.overlay + ', ' : '') + `url('${e.target.result}')`;
    });

    document.getElementById('cropModal').style.display = 'flex';
    if(activeCropperInstance) activeCropperInstance.destroy();
    
    activeCropperInstance = new Cropper(targetImg, {
      aspectRatio: 1,
      viewMode: 1,
      autoCropArea: 1,
      background: false,
      responsive: true
    });
  };
  reader.readAsDataURL(file);
}

function selectPostFilter(filterType, triggerElement) {
  chosenFilterStyleName = filterType;
  document.querySelectorAll('.filter-option').forEach(el => el.classList.remove('active'));
  triggerElement.classList.add('active');
  
  const container = document.getElementById('cropWorkspaceContainer');
  container.className = "crop-workspace f-" + filterType;
  if (filterType === 'aiportrait') loadSelfieSegmentation().catch(() => {});
}

function closeCropModal() {
  document.getElementById('cropModal').style.display = 'none';
  document.getElementById('file').value = "";
  if(activeCropperInstance) activeCropperInstance.destroy();
}

function toggleCommentsVisibility(rowIndex) {
  const tray = document.getElementById(`comments-tray-${rowIndex}`);
  const label = document.getElementById(`toggle-label-${rowIndex}`);
  if(tray.style.display === 'none') {
    tray.style.display = 'block';
    if(label) label.style.display = 'none';
  }
}

function handleWindowScroll() {
  const btn = document.getElementById("backToTop");
  const currentScroll = window.pageYOffset || document.documentElement.scrollTop || document.body.scrollTop || 0;
  
  if (currentScroll > 300) {
    btn.style.setProperty('display', 'flex', 'important');
  } else {
    btn.style.setProperty('display', 'none', 'important');
  }

  if (scrollTimeout) return;
  scrollTimeout = setTimeout(() => {
    scrollTimeout = null;

    const documentHeight = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight, document.body.offsetHeight, document.documentElement.offsetHeight);
    if ((window.innerHeight + currentScroll) >= documentHeight - 400) {
      const filtered = getFilteredPosts();
      if (postsToShow < filtered.length && !isInfiniteScrollLoading) {
        isInfiniteScrollLoading = true;
        postsToShow += 10;
        render();
        setTimeout(() => { isInfiniteScrollLoading = false; }, 200);
      }
    }
  }, 80);
}

async function loadFeed() {
  try {
    const res = await fetch(feedUrl());
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data.error === 'auth') { handleSignedOut("Please sign in again."); return; }
    applyAccountInfo(data);
    feedVersion = data.version || "";
    allPosts = data.posts || [];
    allBios = data.bios || {};
    allAvatars = data.avatars || {};
    saveFeedCache();
    lastPostCount = allPosts.length;
    lastFeedSignature = feedSignature(data);
    incomingPostsCache = null;
    document.getElementById('refreshPill').classList.remove('show');
    render();
    updateMentions(true);
  } catch(e) { console.error("Load failed", e); }
  openDeepLinkedPost();
}

// Cheap fingerprint of everything the feed shows, so any new reaction/comment/bio triggers a refresh
function feedSignature(data) {
  const posts = (data.posts || []).map(p => `${p.rowIndex}:${JSON.stringify(normalizeLikes(p.likes))}:${(p.comments || []).length}:${JSON.stringify((p.comments || []).map(c => c.likes || {}))}:${p.edited ? 1 : 0}:${p.message}`).join('|');
  return posts + JSON.stringify(data.bios || {}) + JSON.stringify(data.avatars || {}) + JSON.stringify((data.requests || []).map(r => r.id));
}

// Handles share links like ?post=150
function openDeepLinkedPost() {
  if (!pendingDeepLinkPost || !allPosts.length) return;
  const id = pendingDeepLinkPost;
  pendingDeepLinkPost = null;
  history.replaceState(null, '', location.pathname);
  if (!allPosts.some(p => p.rowIndex === id)) { showNotif("That post couldn't be found — it may have been removed."); return; }
  scrollToPost(id);
}

async function pollForUpdates() {
  if (_isPollRunning || !authToken) return;
  _isPollRunning = true;
  const isTyping = document.activeElement.tagName === 'INPUT' ||
                   document.activeElement.tagName === 'TEXTAREA';

  if (isTyping) { _isPollRunning = false; return; }

  try {
    const res = await fetch(feedUrl(feedVersion ? { v: feedVersion } : {}));
    const data = await res.json();
    if (data.error === 'auth') { handleSignedOut("You were signed out. Please sign in again."); return; }
    if (data.unchanged) return;
    applyAccountInfo(data);
    feedVersion = data.version || "";
    const newPosts = data.posts || [];

    if (newPosts.length > lastPostCount) {
      const activeUser = document.getElementById('user').value.trim();
      if (newPosts[0] && !sameUser(newPosts[0].user, activeUser)) {
        newPostCount += (newPosts.length - lastPostCount);
        lastPostCount = newPosts.length;
        incomingPostsCache = data;
        document.getElementById('refreshPill').classList.add('show');
        if (!updateMentions(false, newPosts)) showNotif(`${newPosts[0].user} posted something new!`);
        return;
      }
    }

    const signature = feedSignature(data);
    if (signature !== lastFeedSignature && !incomingPostsCache) {
      lastFeedSignature = signature;
      allPosts = newPosts;
      allBios = data.bios || {};
      allAvatars = data.avatars || {};
      lastPostCount = newPosts.length;
      saveFeedCache();
      render();
      updateMentions(false);
    }
  } catch(e) { console.log("Poll failed, will try again..."); }
  finally { _isPollRunning = false; }
}

// The saved feed is only for opening instantly and offline, so a full phone must never stop the app
function saveFeedCache() {
  try { localStorage.setItem("gb_cache", JSON.stringify(allPosts)); }
  catch (e) {
    try { localStorage.setItem("gb_cache", JSON.stringify(allPosts.slice(0, 50))); }
    catch (e2) { try { localStorage.removeItem("gb_cache"); } catch (e3) {} }
  }
}

function acceptNewPosts() {
  if (incomingPostsCache) {
    allPosts = incomingPostsCache.posts || [];
    allBios = incomingPostsCache.bios || {};
    allAvatars = incomingPostsCache.avatars || {};
    saveFeedCache();
    lastPostCount = allPosts.length;
    lastFeedSignature = feedSignature(incomingPostsCache);
    incomingPostsCache = null;
  }
  document.getElementById('refreshPill').classList.remove('show');
  window.scrollTo({ top: 0, behavior: 'smooth' });
  render();
}

function escapeHtml(s) {
  return String(s || "").replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function extractPreviewUrl(message) {
  if (!message) return null;
  const matches = message.match(/https?:\/\/[^\s<>"]+/g);
  if (!matches) return null;
  for (const raw of matches) {
    const url = raw.replace(/[.,!?;:)\]]+$/, '');
    try {
      const host = new URL(url).hostname.replace('www.', '');
      if (host.includes('youtube.com') || host.includes('youtu.be') || host.includes('music.apple.com') || host.includes('giphy.com')) continue;
      return url;
    } catch { continue; }
  }
  return null;
}

// One link-preview lookup, shared by the feed and the share card. `url` is where the link ended up
// after redirects, which is how TikTok's short share links (vm.tiktok.com/…) find their video.
async function fetchMicrolink(url) {
  try {
    const res = await fetch(`https://api.microlink.io/?url=${encodeURIComponent(url)}&palette=false`);
    const json = await res.json();
    const d = json && json.data;
    return (json.status === 'success' && d && (d.title || (d.image && d.image.url)))
      ? { title: d.title || '', description: d.description || '', image: (d.image && d.image.url) || '', siteName: d.publisher || '', url: d.url || '' }
      : null;
  } catch { return null; }
}

// ---- TikTok and Instagram videos ----
// Shown as a tap-to-play box, so nothing heavy loads until someone actually taps it.
function socialVideoFromUrl(url) {
  let u; try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase().replace(/^(www|m)\./, '');
  if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) {
    const m = u.pathname.match(/\/(?:video|v|embed\/v2|player\/v1)\/(\d{8,25})/);
    if (m) return { kind: 'tiktok', id: m[1] };
    if (/^(vm|vt)\.tiktok\.com$/.test(host) || /^\/t\/\w+/.test(u.pathname)) return { kind: 'tiktok', id: '' };
    return null;
  }
  if (host === 'instagram.com') {
    const m = u.pathname.match(/^\/(?:[\w.]+\/)?(reels?|p|tv)\/([\w-]{5,40})(?:\/|$)/);
    if (m) return { kind: 'instagram', id: m[2], path: m[1] === 'p' ? 'p' : 'reel' };
  }
  return null;
}

function findSocialVideo(message) {
  const matches = String(message || '').match(/https?:\/\/[^\s<>"]+/g) || [];
  for (const raw of matches) {
    const url = raw.replace(/[.,!?;:)\]]+$/, '');
    const v = socialVideoFromUrl(url);
    if (v) { v.url = url; return v; }
  }
  return null;
}

// Returns '' when a TikTok short link turns out not to lead to a video (the post then shows a normal link card)
function socialVideoHTML(v) {
  const cached = linkPreviewCache[v.url];
  let id = v.id;
  if (v.kind === 'tiktok' && !id) {
    if (cached === undefined) {
      return `<div class="social-video tiktok pending" data-url="${escapeHtml(v.url)}"><div class="sv-badge">♪ TikTok</div><div class="sv-play"><div class="sv-spinner"></div></div></div>`;
    }
    const resolved = cached && cached.url ? socialVideoFromUrl(cached.url) : null;
    id = resolved && resolved.kind === 'tiktok' ? resolved.id : '';
    if (!id) return '';
  }
  const embed = v.kind === 'tiktok'
    ? `https://www.tiktok.com/player/v1/${id}?embed_from=oembed&music_info=1&description=1&autoplay=1&rel=0`
    : `https://www.instagram.com/${v.path}/${id}/embed/`;
  const poster = cached && cached.image ? `background-image:url('${escapeHtml(cached.image.replace(/['()\\]/g, c => '%' + c.charCodeAt(0).toString(16)))}');` : '';
  const badge = v.kind === 'tiktok' ? '♪ TikTok' : '📸 Instagram';
  return `<div class="social-video ${v.kind}" style="${poster}" data-kind="${v.kind}" data-embed="${escapeHtml(embed)}" onclick="playSocialVideo(this)"><div class="sv-badge">${badge}</div><div class="sv-play"><div class="sv-triangle"></div></div><div class="sv-watch">▶ WATCH</div></div>`;
}

function playSocialVideo(el) {
  const embed = el.dataset.embed;
  if (!embed) return;
  const isIg = el.dataset.kind === 'instagram';
  el.onclick = null;
  el.classList.add('playing');
  el.style.backgroundImage = '';
  el.innerHTML = `<iframe class="${isIg ? 'ig-embed' : 'tt-embed'}" src="${escapeHtml(embed)}" frameborder="0" scrolling="no" allow="autoplay; encrypted-media; fullscreen; picture-in-picture; clipboard-write" allowfullscreen></iframe>`;
}

// Instagram's player says how tall it needs to be; grow the box to fit
window.addEventListener('message', (e) => {
  if (e.origin !== 'https://www.instagram.com') return;
  let d; try { d = typeof e.data === 'string' ? JSON.parse(e.data) : e.data; } catch { return; }
  if (!d || d.type !== 'MEASURE' || !d.details || !(d.details.height > 0)) return;
  document.querySelectorAll('iframe.ig-embed').forEach(f => {
    if (f.contentWindow === e.source) f.style.height = Math.min(Math.round(d.details.height), 1400) + 'px';
  });
});

// Looks up where TikTok short links lead, then swaps in the player (or a normal link card)
function hydrateSocialVideos() {
  document.querySelectorAll('.social-video.pending').forEach(async (el) => {
    const url = el.dataset.url;
    if (!url) return;
    const swap = () => document.querySelectorAll('.social-video.pending').forEach(e => {
      if (e.dataset.url !== url) return;
      const html = socialVideoHTML(Object.assign(socialVideoFromUrl(url) || {}, { url }));
      const data = linkPreviewCache[url];
      e.outerHTML = html || (data ? renderLinkPreviewHTML(data, url) : '');
    });
    if (linkPreviewCache[url] !== undefined) { swap(); return; }
    if (linkPreviewFetchesInFlight.has(url)) return;
    linkPreviewFetchesInFlight.add(url);
    linkPreviewCache[url] = await fetchMicrolink(url);
    linkPreviewFetchesInFlight.delete(url);
    saveLinkPreviewCache();
    swap();
  });
}

function saveLinkPreviewCache() {
  try {
    const keys = Object.keys(linkPreviewCache);
    if (keys.length > 150) { keys.slice(0, keys.length - 150).forEach(k => delete linkPreviewCache[k]); }
    localStorage.setItem("gb_link_preview_cache", JSON.stringify(linkPreviewCache));
  } catch (e) { /* storage full or unavailable, skip caching */ }
}

function renderLinkPreviewHTML(data, url) {
  const host = (() => { try { return new URL(url).hostname.replace('www.', ''); } catch { return url; } })();
  const site = data.siteName || host;
  const imgHTML = data.image ? `<div class="link-preview-img-wrap"><img class="link-preview-img" src="${escapeHtml(data.image)}" loading="lazy" onerror="this.parentElement.remove()"></div>` : '';
  const titleHTML = data.title ? `<div class="link-preview-title">${escapeHtml(data.title)}</div>` : '';
  const descHTML = data.description ? `<div class="link-preview-desc">${escapeHtml(data.description)}</div>` : '';
  return `<a href="${escapeHtml(url)}" target="_blank" rel="noopener" class="link-preview-card">${imgHTML}<div class="link-preview-body"><div class="link-preview-site">🔗 ${escapeHtml(site)}</div>${titleHTML}${descHTML}</div></a>`;
}

async function buildLinkPreviewShareHTML(post, amShareMatch) {
  if (amShareMatch) return '';
  const previewUrl = extractPreviewUrl(post.message);
  if (!previewUrl) return '';

  let previewData = linkPreviewCache[previewUrl];
  if (previewData === undefined) {
    previewData = await Promise.race([
      (async () => {
        const result = await fetchMicrolink(previewUrl);
        linkPreviewCache[previewUrl] = result;
        saveLinkPreviewCache();
        return result;
      })(),
      new Promise(res => setTimeout(() => res(null), 4000))
    ]);
  }
  if (!previewData) return '';

  const safePreviewImg = previewData.image
    ? await Promise.race([base64CacheProxy(previewData.image), new Promise(res => setTimeout(() => res(""), 3000))])
    : "";
  const previewHost = (() => { try { return new URL(previewUrl).hostname.replace('www.', ''); } catch { return previewUrl; } })();
  return `<div style="margin-top:10px;border:1px solid #e0e2e5;border-radius:10px;overflow:hidden;">
    ${safePreviewImg ? `<img src="${escapeHtml(safePreviewImg)}" style="width:100%;aspect-ratio:1.91/1;object-fit:cover;display:block;">` : ''}
    <div style="padding:10px 12px;background:#fafbfc;text-align:left;">
      <div style="font-size:10px;color:#65676b;text-transform:uppercase;font-weight:bold;letter-spacing:0.3px;margin-bottom:3px;">🔗 ${escapeHtml(previewData.siteName || previewHost)}</div>
      ${previewData.title ? `<div style="font-size:13px;font-weight:bold;color:#1c1e21;line-height:1.3;">${escapeHtml(previewData.title)}</div>` : ''}
    </div>
  </div>`;
}

function applyLinkPreviewToEl(el, url) {
  const data = linkPreviewCache[url];
  if (!data) { el.remove(); return; }
  el.outerHTML = renderLinkPreviewHTML(data, url);
}

function hydrateLinkPreviews() {
  document.querySelectorAll('.link-preview-card.loading').forEach(async (el) => {
    const url = el.dataset.url;
    if (!url) return;
    if (linkPreviewCache[url] !== undefined) { applyLinkPreviewToEl(el, url); return; }
    if (linkPreviewFetchesInFlight.has(url)) return;
    linkPreviewFetchesInFlight.add(url);
    linkPreviewCache[url] = await fetchMicrolink(url);
    linkPreviewFetchesInFlight.delete(url);
    saveLinkPreviewCache();
    document.querySelectorAll('.link-preview-card.loading').forEach(e => { if (e.dataset.url === url) applyLinkPreviewToEl(e, url); });
  });
}

function base64CacheProxy(url) {
  return new Promise((resolve) => {
    if (!url || url.length < 10) return resolve("");
    if (url.startsWith('data:image')) return resolve(url);

    const img = new Image();
    img.crossOrigin = "anonymous";
    img.src = url + (url.includes('?') ? '&' : '?') + 't=' + new Date().getTime();
    
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const outCtx = canvas.getContext('2d');
        outCtx.drawImage(img, 0, 0);
        resolve(canvas.toDataURL('image/jpeg', 0.9));
      } catch(err) {
        console.warn("CORS proxy canvas write failed.", err);
        resolve(""); 
      }
    };
    img.onerror = () => resolve("");
  });
}

let notifTimer = null;
function showNotif(msg, onClick) {
  const b = document.getElementById('notifBanner');
  document.getElementById('notifText').textContent = "🦄 " + msg;
  b.onclick = () => { dismissNotif(); if (onClick) onClick(); };
  b.classList.add('show');
  document.getElementById('navBadge').textContent = newPostCount;
  document.getElementById('navBadge').style.display = newPostCount > 0 ? 'flex' : 'none';
  clearTimeout(notifTimer);
  notifTimer = setTimeout(dismissNotif, 5000);
}

function dismissNotif() {
  const b = document.getElementById('notifBanner');
  if(b) b.classList.remove('show');
  document.getElementById('navBadge').style.display = 'none';
  newPostCount = 0;
}

function setFilter(type, val) {
  if (filterVal === val && filterType === type) { 
    filterVal = null; filterType = null; 
  } else { 
    filterVal = val; filterType = type; 
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  render();
}

function getAvatarMarkup(user, sizeClass) {
  const ava = ciLookup(allAvatars, user);
  if (!ava || ava === "" || ava === "undefined") return `<div class="${sizeClass}">🦄</div>`;
  return `<img src="${escapeHtml(ava)}" class="${sizeClass}" loading="lazy" onerror="if (this.parentNode) this.outerHTML='<div class=&quot;${sizeClass}&quot;>🦄</div>'">`;
}

async function uploadAvatar(user) {
  const file = document.getElementById('avaPick').files[0];
  if(!file) return;
  const btn = document.getElementById('editBioBtn');
  if(btn) btn.innerText = "Processing...";
  
  const base64 = await compressImage(file);
  await apiPost({ action: 'updateBio', bio: ciLookup(allBios, user) || "", avatar: base64 });
  setTimeout(async () => { await loadFeed(); if(btn) btn.innerText = "Edit Bio"; render(); }, 1500);
}

async function saveBio(user) {
  const bio = document.getElementById('newBio').value;
  const canonical = canonicalUser(user);
  allBios[canonical] = bio;
  render();
  await apiPost({ action: 'updateBio', bio: bio, avatar: ciLookup(allAvatars, user) || "" });
  setTimeout(loadFeed, 1000);
}

// Safe for a JS string argument inside a double-quoted HTML attribute: onclick="fn(${jsArg(x)})"
function jsArg(v) { return escapeHtml(JSON.stringify(String(v == null ? '' : v))); }
function escapeRegex(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

let _knownUsersRef = null, _knownUsers = [], _tokenRegex = /(https?:\/\/[^\s]+)|#(\w+)|@(\w+)/g;
// Everyone who has posted, commented or has a profile, using each person's most common spelling
function getKnownUsers() {
  if (_knownUsersRef === allPosts) return _knownUsers;
  _knownUsersRef = allPosts;
  const spellings = {};
  const add = n => {
    n = (n || '').trim(); if (!n) return;
    const k = normUser(n); spellings[k] = spellings[k] || {};
    spellings[k][n] = (spellings[k][n] || 0) + 1;
  };
  allPosts.forEach(p => { add(p.user); (p.comments || []).forEach(c => add(c.user)); });
  Object.keys(allBios).forEach(add); Object.keys(allAvatars).forEach(add);
  _knownUsers = Object.values(spellings).map(v => Object.entries(v).sort((a, b) => b[1] - a[1])[0][0]);
  const names = _knownUsers.map(escapeRegex).sort((a, b) => b.length - a.length);
  // Full names (which can contain spaces and dots) win over a bare @word
  _tokenRegex = new RegExp(`(https?:\\/\\/[^\\s]+)|#(\\w+)|@(${names.length ? `(?:${names.join('|')})(?!\\w)|` : ''}\\w+)`, 'gi');
  return _knownUsers;
}

function renderTextToken(match, url, tag, mention) {
  if (url) {
    const href = escapeHtml(url);
    try {
      let shortName = new URL(url).hostname.replace('www.', '');
      if (shortName.includes('youtube.com') || shortName.includes('youtu.be')) {
        return `<a href="${href}" target="_blank" rel="noopener" style="color:#ff0000; text-decoration:none; font-weight:600; background:#fff0f0; padding:2px 8px; border-radius:4px; display:inline-block; margin:2px 0;">🎬 YouTube</a>`;
      }
      const sv = socialVideoFromUrl(url);
      if (sv && sv.kind === 'tiktok') {
        return `<a href="${href}" target="_blank" rel="noopener" style="color:#111; text-decoration:none; font-weight:600; background:#eef9fa; padding:2px 8px; border-radius:4px; display:inline-block; margin:2px 0;">♪ TikTok</a>`;
      }
      if (sv && sv.kind === 'instagram') {
        return `<a href="${href}" target="_blank" rel="noopener" style="color:#c13584; text-decoration:none; font-weight:600; background:#fdf0f7; padding:2px 8px; border-radius:4px; display:inline-block; margin:2px 0;">📸 Instagram</a>`;
      }
      if (shortName.includes('music.apple.com')) {
        return `<a href="${href}" target="_blank" rel="noopener" style="color:#fa243c; text-decoration:none; font-weight:600; background:#fff0f2; padding:2px 8px; border-radius:4px; display:inline-block; margin:2px 0;">🎵 Apple Music</a>`;
      }
      if (shortName.length > 20) shortName = shortName.substring(0, 18) + '...';
      return `<a href="${href}" target="_blank" rel="noopener" style="color:#3b5998; text-decoration:none; font-weight:600; background:#f0f2f5; padding:2px 8px; border-radius:4px; white-space:nowrap; display:inline-block; margin:2px 0;">🔗 ${escapeHtml(shortName)}</a>`;
    } catch(e) {
      const fallback = url.length > 25 ? url.substring(0, 22) + '...' : url;
      return `<a href="${href}" target="_blank" rel="noopener" style="color:#3b5998;">${escapeHtml(fallback)}</a>`;
    }
  }
  if (tag) {
    return `<span style="color:var(--gb-hover);font-weight:bold;cursor:pointer" onclick="setFilter('hashtag',${jsArg(match.toLowerCase())})">${escapeHtml(match)}</span>`;
  }
  if (mention) {
    const known = getKnownUsers().find(n => sameUser(n, mention));
    const click = known ? ` style="cursor:pointer" onclick="setFilter('author',${jsArg(known)})"` : '';
    return `<span class="mention-tag"${click}>@${escapeHtml(mention)}</span>`;
  }
  return escapeHtml(match);
}

// Escapes user text and turns links, #tags and @mentions into markup
function highlightHashtags(t) {
  if (!t) return "";
  getKnownUsers();
  const text = String(t);
  let out = '', last = 0;
  for (const m of text.matchAll(_tokenRegex)) {
    out += escapeHtml(text.slice(last, m.index));
    out += renderTextToken(m[0], m[1], m[2], m[3]);
    last = m.index + m[0].length;
  }
  return out + escapeHtml(text.slice(last));
}

function onImageLoad(imgElement) {
  imgElement.classList.add('loaded');
  const skeleton = imgElement.previousElementSibling;
  if (skeleton && skeleton.classList.contains('skeleton-loader')) {
    skeleton.style.display = 'none';
  }
}

function postMatchesSearch(p, s) {
  if (!s) return true;
  if ((p.message || "").toLowerCase().includes(s) || (p.user || "").toLowerCase().includes(s)) return true;
  return (p.comments || []).some(c => (c.text || "").toLowerCase().includes(s) || (c.user || "").toLowerCase().includes(s));
}

function getFilteredPosts() {
  const s = document.getElementById('searchBar').value.trim().toLowerCase();
  let filtered = allPosts.filter(p => postMatchesSearch(p, s));
  if (filterVal) {
    if (filterType === 'author') filtered = filtered.filter(p => sameUser(p.user, filterVal));
    if (filterType === 'likes') filtered = filtered.filter(p => allReactors(p).some(n => sameUser(n, filterVal)));
    if (filterType === 'hashtag') {
      const tag = filterVal.toLowerCase();
      filtered = filtered.filter(p => (p.message || "").toLowerCase().includes(tag) || (p.comments || []).some(c => (c.text || "").toLowerCase().includes(tag)));
    }
  }
  return filtered;
}

function render() {
  const u = document.getElementById('user').value.trim();
  const s = document.getElementById('searchBar').value.trim().toLowerCase();
  const statusEl = document.getElementById('filterStatus');
  const composer = document.getElementById('postComposer');
  const feedEl = document.getElementById('feed');
  
  const filtered = getFilteredPosts();

  if (filterVal) {
    composer.style.display = "none";
    if (filterType === 'author') {
        const bio = escapeHtml(ciLookup(allBios, filterVal) || "A mysterious Gooldbooker.");
        const isMe = sameUser(filterVal, u);
        statusEl.innerHTML = `<div class="card" style="text-align:center;">${getAvatarMarkup(filterVal, 'avatar-large')}${isMe ? `<input type="file" id="avaPick" style="display:none" onchange="uploadAvatar(${jsArg(u)})"><button class="btn-alt" style="margin-bottom:10px" onclick="document.getElementById('avaPick').click()">Change Photo</button>` : ''}<h2 style="margin:0">${escapeHtml(filterVal)}</h2><p style="font-style:italic; color:#555">"${bio}"</p>${isMe ? `<div id="bioEdit" style="display:none"><textarea id="newBio">${bio}</textarea><button class="btn" onclick="saveBio(${jsArg(u)})">Save</button></div><button class="btn-alt" id="editBioBtn" onclick="document.getElementById('bioEdit').style.display='block'; this.style.display='none'">Edit Bio</button>${settingsHTML()}<hr style="border:0; border-top:1px solid #eee; margin:15px 0;"><div class="auth-muted" style="margin-bottom:10px;">🔒 Signed in on this device</div><div style="display:flex; gap:8px;"><button class="btn btn-alt" style="flex:1;" onclick="signOut(false)">Sign out</button><button class="btn btn-alt" style="flex:1; color:#c0392b;" onclick="signOut(true)">Sign out everywhere</button></div>` : ''}<hr style="border:0; border-top:1px solid #eee; margin:15px 0;"><button class="btn-alt" onclick="setFilter(null,null)">← Back to Feed</button></div>`;
    } else {
        let label = escapeHtml(filterType === 'likes' ? `Liked by ${filterVal}` : `Tagged ${filterVal}`);
        statusEl.innerHTML = `<div class="card" style="display:flex; justify-content:space-between; align-items:center;"><span>Showing: <b>${label}</b></span><button class="btn-alt" onclick="setFilter(null,null)">Clear</button></div>`;
    }
  } else { composer.style.display = "block"; statusEl.innerHTML = ""; }
  
  renderJoinRequests();
  const totalInFilter = filtered.length;
  const preserved = captureFeedState();

  const feedHTML = filtered.slice(0, postsToShow).map((p, index) => {
    try {
      let mediaHTML = "";
      const imgs = getPostImages(p);
      if (imgs.length === 1) {
        const existingImg = document.querySelector(`#post-${p.rowIndex} .post-img`);
        if (existingImg && existingImg.getAttribute('src') === imgs[0]) {
          mediaHTML = existingImg.closest('.img-container').outerHTML;
        } else {
          mediaHTML = `<div class="img-container"><div class="skeleton-loader"></div><img src="${escapeHtml(imgs[0])}" class="post-img" loading="lazy" onload="onImageLoad(this)"></div>`;
        }
      } else if (imgs.length > 1) {
        const startIdx = Math.min(preserved.carousels[p.rowIndex] || 0, imgs.length - 1);
        mediaHTML = `<div class="carousel" id="carousel-${p.rowIndex}" data-idx="${startIdx}" data-row="${p.rowIndex}">
          ${imgs.map((src, i) => `<img src="${escapeHtml(src)}" class="post-img carousel-slide${i===startIdx?' active':''}" loading="lazy">`).join('')}
          <button class="car-btn car-prev" onclick="carouselMove(${p.rowIndex},-1)">&#8249;</button>
          <button class="car-btn car-next" onclick="carouselMove(${p.rowIndex},1)">&#8250;</button>
          <div class="car-dots">${imgs.map((_,i) => `<span class="car-dot${i===startIdx?' active':''}" onclick="carouselGo(${p.rowIndex},${i})"></span>`).join('')}</div>
        </div>`;
      }

      const ytMatch = (p.message || "").match(/(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
      if (ytMatch && ytMatch[1]) {
        const videoId = ytMatch[1];
        const thumbUrl = `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`;
        mediaHTML += `<div style="margin-top:10px; position:relative; aspect-ratio: 16/9; width:100%; overflow:hidden; border-radius:8px; background: #000 url(${thumbUrl}) center/cover no-repeat; cursor:pointer;" onclick="playYouTube(this, '${videoId}')"><div style="position:absolute; top:50%; left:50%; transform:translate(-50%, -50%); width:60px; height:60px; background:rgba(0,0,0,0.7); border-radius:50%; display:flex; align-items:center; justify-content:center; border:3px solid white;"><div style="width: 0; height: 0; border-top: 15px solid transparent; border-bottom: 15px solid transparent; border-left: 25px solid white; margin-left: 5px;"></div></div><div style="position:absolute; bottom:10px; right:10px; background:rgba(0,0,0,0.8); color:white; padding:2px 6px; border-radius:4px; font-size:10px; font-weight:bold;">▶ WATCH</div></div>`;
      }

      const amMatch = (p.message || "").match(/https?:\/\/music\.apple\.com\/[^\s"<>]+/);
      if (amMatch) {
        const embedUrl = amMatch[0].replace('https://music.apple.com/', 'https://embed.music.apple.com/');
        mediaHTML += `<div style="margin-top:10px; border-radius:12px; overflow:hidden; width:100%;">
          <iframe allow="autoplay *; encrypted-media *; fullscreen *; clipboard-write"
            frameborder="0" height="175"
            style="width:100%;overflow:hidden;border-radius:12px;background:transparent;"
            sandbox="allow-forms allow-popups allow-same-origin allow-scripts allow-storage-access-by-user-activation allow-top-navigation-by-user-activation"
            src="${escapeHtml(embedUrl)}"></iframe>
        </div>`;
      }

      const socialVideo = (!ytMatch && !amMatch) ? findSocialVideo(p.message) : null;
      const socialHTML = socialVideo ? socialVideoHTML(socialVideo) : '';
      mediaHTML += socialHTML;

      if (!ytMatch && !amMatch && !socialHTML) {
        const previewUrl = extractPreviewUrl(p.message);
        if (previewUrl) {
          const cached = linkPreviewCache[previewUrl];
          if (cached === undefined) {
            mediaHTML += `<a href="${escapeHtml(previewUrl)}" target="_blank" rel="noopener" class="link-preview-card loading" data-url="${escapeHtml(previewUrl)}"><div class="link-preview-img-wrap"><div class="skeleton-loader"></div></div></a>`;
          } else if (cached) {
            mediaHTML += renderLinkPreviewHTML(cached, previewUrl);
          }
        }
      }

      const likeBadge = (filterType === 'likes') ? `<span style="color:#e74c3c; font-size:11px; font-weight:normal; background:#fff0f0; padding:2px 6px; border-radius:10px; margin-left:8px; border:1px solid #ffccd5;">❤️ ${index + 1} of ${totalInFilter}</span>` : '';
      const reactions = normalizeLikes(p.likes);
      const reactionCount = Object.keys(reactions).length;
      const likeNames = reactionCount > 0 ? reactionNamesHTML(reactions) : '';
      const reactionBarHTML = ['❤️','🤯','😡','🙄','😉'].map(em => { const cnt = Object.values(reactions).filter(e=>e===em).length; const isActive = ciLookup(reactions, u)===em; return `<button class="reaction-btn${isActive?' active':''}" data-emoji="${em}" onclick="apiCall('like',${p.rowIndex},event,'${em}')">${em}${cnt>0?` <span class='rxn-count'>${cnt}</span>`:''}</button>`; }).join('');
      const comments = p.comments || [];
      const totalCommentsCount = comments.length;
      const trayOpen = preserved.openTrays.has(String(p.rowIndex));
      const initialComments = comments.slice(0, 2);
      const hiddenComments = comments.slice(2);
      
      let toggleLabelHTML = "";
      if(totalCommentsCount > 2 && !trayOpen) { toggleLabelHTML = `<div id="toggle-label-${p.rowIndex}" style="color:var(--gb-blue); font-size:12px; font-weight:bold; margin-top:8px; cursor:pointer;" onclick="toggleCommentsVisibility(${p.rowIndex})">💬 View all ${totalCommentsCount} comments</div>`; }

      return `<div class="card" id="post-${p.rowIndex}"><div class="user-header">${getAvatarMarkup(p.user, 'avatar-small')}<div class="user-info"><div style="display:flex; align-items:center;"><span class="user-name" onclick="setFilter('author', ${jsArg(p.user)})">${escapeHtml(p.user)}</span>${likeBadge}</div><span class="time-stamp">${timeAgo(p.timestamp)}${p.edited ? ' · edited' : ''}</span></div></div>${editingPost && editingPost.rowIndex === p.rowIndex ? editBoxHTML(p) : `<p style="margin:10px 0;">${highlightHashtags(p.message)}</p>`}${mediaHTML}<div style="margin-top:12px; display:flex; flex-direction:column; gap:8px;"><div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;"><div class="reaction-bar">${reactionBarHTML}</div><button class="btn-alt" onclick="sharePost(${p.rowIndex}, event)">🔗 Share</button>${canEditPost(p, u) && !(editingPost && editingPost.rowIndex === p.rowIndex) ? `<button class="btn-alt" onclick="startEditPost(${p.rowIndex})">✏️ Edit</button>` : ''}</div><div class="liked-by-container" style="font-size:11px; color:#65676b; margin-left:5px; line-height:1.4; display: ${reactionCount > 0 ? 'block' : 'none'};">Reacted: <span class="liked-by-list">${likeNames}</span></div></div><div class="comment-section" style="margin-top:10px;"><div class="comments-list">${initialComments.map((c, i) => renderCommentHTML(c, p.rowIndex, i)).join('')}${toggleLabelHTML}<div id="comments-tray-${p.rowIndex}" style="display:${trayOpen ? 'block' : 'none'};">${hiddenComments.map((c, i) => renderCommentHTML(c, p.rowIndex, i + 2)).join('')}</div></div><div style="margin-top:10px"><input id="c-${p.rowIndex}" class="reply-input" data-row="${p.rowIndex}" enterkeyhint="send" placeholder="Reply..." style="margin-bottom:0; font-size:13px!important;"><button class="btn-comment" onclick="apiCall('comment', ${p.rowIndex})">Post Reply</button></div></div></div>`;
    } catch (err) { console.error("Error rendering post:", err); return `<div class="card">Error loading this post.</div>`; }
  }).join('');

  feedEl.innerHTML = feedHTML || '<div class="card">No posts found.</div>';
  restoreFeedState(preserved);
  hydrateLinkPreviews();
  hydrateSocialVideos();
  
  if (postsToShow < totalInFilter) {
    document.getElementById('loadMore').style.display = 'block';
  } else {
    document.getElementById('loadMore').style.display = 'none';
  }
  
  if (!filterVal && !s) updateSidebar();
  // Photos arrive with the feed, after the composer was first drawn
  renderPostingAs();
  scheduleEditButtonExpiry();
}

function commentTime(c) { return c.time || c.timestamp; }

// ---- Editing your own post (text only, for an hour) ----

const EDIT_WINDOW_MS = 60 * 60 * 1000;
let editingPost = null; // { rowIndex, draft } while an edit box is open
let editButtonTimer = null;

function canEditPost(p, me) {
  const age = Date.now() - new Date(p.timestamp).getTime();
  return !!me && sameUser(p.user, me) && age >= -5 * 60000 && age < EDIT_WINDOW_MS;
}

// Re-draw when the next Edit button is due to disappear, so it doesn't linger past the hour
function scheduleEditButtonExpiry() {
  clearTimeout(editButtonTimer);
  const me = document.getElementById('user').value.trim();
  const ends = allPosts.filter(p => canEditPost(p, me)).map(p => new Date(p.timestamp).getTime() + EDIT_WINDOW_MS - Date.now());
  if (ends.length) editButtonTimer = setTimeout(() => { if (!editingPost) render(); else scheduleEditButtonExpiry(); }, Math.max(1000, Math.min(...ends) + 500));
}

function editBoxHTML(p) {
  return `<div class="edit-box"><textarea id="edit-${p.rowIndex}" class="edit-input" rows="3" oninput="if (editingPost) editingPost.draft = this.value">${escapeHtml(editingPost.draft)}</textarea>
    <div style="display:flex; gap:8px;"><button class="btn" id="edit-save-${p.rowIndex}" style="flex:1;" onclick="saveEditPost(${p.rowIndex})">Save</button><button class="btn btn-alt" style="flex:1;" onclick="cancelEditPost()">Cancel</button></div></div>`;
}

function startEditPost(rowIndex) {
  const p = allPosts.find(x => x.rowIndex === rowIndex);
  if (!p) return;
  if (!canEditPost(p, document.getElementById('user').value.trim())) { showNotif("Posts can only be edited for an hour after they're posted."); render(); return; }
  editingPost = { rowIndex, draft: p.message || '' };
  render();
  const box = document.getElementById(`edit-${rowIndex}`);
  if (box) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
}

function cancelEditPost() { editingPost = null; render(); }

async function saveEditPost(rowIndex) {
  const p = allPosts.find(x => x.rowIndex === rowIndex);
  const box = document.getElementById(`edit-${rowIndex}`);
  if (!p || !box) return;
  const text = box.value.trim();
  if (!text) return alert("A post can't be empty.");
  if (text === (p.message || '').trim()) { cancelEditPost(); return; }
  const btn = document.getElementById(`edit-save-${rowIndex}`);
  if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
  try {
    const r = await apiPost({ action: 'editPost', rowIndex, message: text });
    if (!r.ok) {
      alert(r.message || "That didn't save — please try again.");
      if (r.error === 'tooLate' || r.error === 'forbidden' || r.error === 'missing') { editingPost = null; render(); }
      else if (btn) { btn.disabled = false; btn.textContent = 'Save'; }
      return;
    }
    p.message = text; p.edited = true;
    editingPost = null;
    lastFeedSignature = feedSignature({ posts: allPosts, bios: allBios, avatars: allAvatars, requests: joinRequests });
    saveFeedCache();
    render();
  } catch (e) {
    alert("Couldn't reach theGooldbook. Please try again.");
    if (btn) { btn.disabled = false; btn.textContent = 'Save'; }
  }
}

function renderCommentHTML(c, rowIndex, idx) {
  const rx = rowIndex === undefined ? '' : `<div class="c-rx" id="crx-${rowIndex}-${idx}">${commentReactionsHTML(c, rowIndex, idx)}</div>`;
  return `<div class="comment-box"><div style="display:flex; justify-content:space-between;"><b>${escapeHtml(c.user)}</b><span style="font-size:10px; color:#888;">${timeAgo(commentTime(c)) || 'just now'}</span></div><div>${highlightHashtags(c.text)}</div>${rx}</div>`;
}

// ---- Comment reactions ----

const COMMENT_EMOJIS = ['❤️', '🤯', '😡', '🙄', '😉'];
let openCommentPicker = null; // "row-idx" of the comment whose picker is open

function commentReactionsHTML(c, rowIndex, idx) {
  const likes = c.likes || {};
  const me = document.getElementById('user').value.trim();
  const mine = ciLookup(likes, me);
  const chips = COMMENT_EMOJIS.map(em => {
    const n = Object.values(likes).filter(e => e === em).length;
    return n ? `<button class="c-rx-chip${mine === em ? ' active' : ''}" onclick="toggleCommentPicker(${rowIndex}, ${idx})">${em} <span>${n}</span></button>` : '';
  }).join('');
  const open = openCommentPicker === `${rowIndex}-${idx}`;
  const who = Object.entries(likes).map(([n, e]) => `${escapeHtml(n)} ${escapeHtml(e)}`).join(' · ');
  const picker = open ? `<div class="c-rx-panel">
      <div class="c-rx-pick">${COMMENT_EMOJIS.map(em => `<button class="${mine === em ? 'active' : ''}" onclick="reactToComment(${rowIndex}, ${idx}, '${em}')">${em}</button>`).join('')}</div>
      ${who ? `<div class="c-rx-who">${who}</div>` : ''}
    </div>` : '';
  return `${chips}<button class="c-rx-add" aria-label="React to comment" onclick="toggleCommentPicker(${rowIndex}, ${idx})">😀+</button>${picker}`;
}

function refreshCommentReactions(rowIndex, idx) {
  const p = allPosts.find(x => x.rowIndex === rowIndex);
  const el = document.getElementById(`crx-${rowIndex}-${idx}`);
  if (p && el && p.comments[idx]) el.innerHTML = commentReactionsHTML(p.comments[idx], rowIndex, idx);
}

function toggleCommentPicker(rowIndex, idx) {
  const key = `${rowIndex}-${idx}`;
  const previous = openCommentPicker;
  openCommentPicker = previous === key ? null : key;
  if (previous && previous !== key) { const [r, i] = previous.split('-').map(Number); refreshCommentReactions(r, i); }
  refreshCommentReactions(rowIndex, idx);
}

function reactToComment(rowIndex, idx, em) {
  const user = document.getElementById('user').value.trim();
  const p = allPosts.find(x => x.rowIndex === rowIndex);
  if (!user || !p || !p.comments[idx]) return;
  const c = p.comments[idx];
  const likes = c.likes || {};
  const key = ciKey(likes, user);
  if (likes[key] === em) delete likes[key]; else likes[key] = em;
  c.likes = likes;
  openCommentPicker = null;
  refreshCommentReactions(rowIndex, idx);
  apiPost({ action: 'commentReact', rowIndex, commentIndex: idx, emoji: em }).then(warnIfNotSaved, warnIfNotSaved);
}

// Reactions on a post's comments count alongside reactions on the post itself
function commentReactionCount(p) {
  return (p.comments || []).reduce((n, c) => n + Object.keys(c.likes || {}).length, 0);
}
function totalReactionCount(p) { return Object.keys(normalizeLikes(p.likes)).length + commentReactionCount(p); }
// One name per reaction given on this post or its comments
function allReactors(p) {
  return Object.keys(normalizeLikes(p.likes)).concat(...(p.comments || []).map(c => Object.keys(c.likes || {})));
}
// "❤️ 2 🤯 1" for a comment, or "" if nobody reacted
function commentReactionSummary(c) {
  const likes = Object.values(c.likes || {});
  return COMMENT_EMOJIS.map(em => { const n = likes.filter(e => e === em).length; return n ? `${em} ${n}` : ''; }).filter(Boolean).join('  ');
}

function reactionNamesHTML(reactions) {
  return Object.entries(reactions).map(([n, e]) => `<b style="color:var(--gb-blue); cursor:pointer;" onclick="setFilter('author', ${jsArg(n.trim())})">${escapeHtml(n.trim())} ${escapeHtml(e)}</b>`).join(', ');
}

// Re-rendering the feed (e.g. on a live update) shouldn't lose a half-typed reply,
// reset a carousel, or collapse comments someone opened
function captureFeedState() {
  const state = { replies: {}, carousels: {}, openTrays: new Set(), focusedId: null };
  document.querySelectorAll('#feed .reply-input').forEach(i => { if (i.value) state.replies[i.id] = i.value; });
  document.querySelectorAll('#feed .carousel').forEach(c => { state.carousels[c.dataset.row] = parseInt(c.dataset.idx) || 0; });
  document.querySelectorAll('#feed [id^="comments-tray-"]').forEach(t => { if (t.style.display === 'block') state.openTrays.add(t.id.replace('comments-tray-', '')); });
  if (document.activeElement && document.activeElement.closest && document.activeElement.closest('#feed')) state.focusedId = document.activeElement.id;
  return state;
}

function restoreFeedState(state) {
  Object.entries(state.replies).forEach(([id, v]) => { const i = document.getElementById(id); if (i) i.value = v; });
  if (state.focusedId) { const el = document.getElementById(state.focusedId); if (el) el.focus({ preventScroll: true }); }
}

// Local calendar day number, so "consecutive days" follows the viewer's own midnight
function dayIndex(d) { const t = new Date(d); return Math.floor((t.getTime() - t.getTimezoneOffset() * 60000) / 86400000); }

// Days each person posted or commented, keyed by normalized name
function activityDaysByUser() {
  const days = {};
  const add = (name, when) => {
    if (!name || !when || isNaN(new Date(when))) return;
    const k = normUser(name);
    (days[k] = days[k] || new Set()).add(dayIndex(when));
  };
  allPosts.forEach(p => {
    add(p.user, p.timestamp);
    (p.comments || []).forEach(c => add(c.user, commentTime(c)));
  });
  return days;
}

// Consecutive active days ending today (or yesterday, so a streak survives until you miss a whole day)
function currentStreakFromDays(daySet, today) {
  let d = daySet.has(today) ? today : (daySet.has(today - 1) ? today - 1 : null);
  if (d === null) return 0;
  let n = 0;
  while (daySet.has(d)) { n++; d--; }
  return n;
}

function bestStreakInWindow(daySet, today) {
  let best = 0, run = 0;
  for (let d = today - ACTIVITY_WINDOW_DAYS + 1; d <= today; d++) {
    run = daySet.has(d) ? run + 1 : 0;
    best = Math.max(best, run);
  }
  return best;
}

function isWithinActivityWindow(when) {
  const t = new Date(when).getTime();
  return !isNaN(t) && Date.now() - t <= ACTIVITY_WINDOW_DAYS * 86400000;
}

function updateSidebar() {
  if (_sidebarCacheRef === allPosts) return;
  _sidebarCacheRef = allPosts;
  const myName = document.getElementById('user').value.trim();
  document.getElementById('myProfileLink').innerHTML = myName ? `<div class="sidebar-card" style="cursor:pointer; color:var(--gb-blue); font-weight:bold; display:flex; align-items:center; gap:10px;" onclick="setFilter('author', ${jsArg(myName)})">${getAvatarMarkup(myName, 'avatar-small')} My Profile</div>` : "";
  
  const engagement = p => totalReactionCount(p) + (p.comments?.length || 0);
  const recentPosts = allPosts.filter(p => isWithinActivityWindow(p.timestamp));
  const topPosts = [...recentPosts].sort((a,b) => engagement(b) - engagement(a)).slice(0,3);
  document.getElementById('trending').innerHTML = `<div class="sidebar-card"><b style="color: #e67e22;">🔥 Trending Activity</b> <span class="trend-stats" style="display:inline">· last ${ACTIVITY_WINDOW_DAYS} days</span><br>${topPosts.map(p => `<div class="sidebar-item" onclick="scrollToPost(${p.rowIndex})"><div style="font-weight:bold; color:var(--gb-blue);">${escapeHtml(p.user)}</div><div style="font-size:11px; color:#666; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHtml(p.message)}</div><span class="trend-stats">❤️ ${totalReactionCount(p)} • 💬 ${p.comments.length}</span></div>`).join('') || '<div style="color:#888; font-size:11px; padding:4px 0;">Quiet month!</div>'}</div>`;

  const lCounts = {}; allPosts.forEach(p => allReactors(p).forEach(n => { const k = ciKey(lCounts, n); lCounts[k] = (lCounts[k]||0)+1; }));
  const topLikers = Object.entries(lCounts).sort((a,b)=>b[1]-a[1]).slice(0,3);
  document.getElementById('leaderboard').innerHTML = `<div class="sidebar-card"><b>🏆 Top Likers</b><br>${topLikers.map(([n,c], i) => `<div class="sidebar-item" onclick="setFilter('likes',${jsArg(n)})">${i===0?'🥇':i===1?'🥈':'🥉'} ${escapeHtml(n)} <b>${c} ❤️</b></div>`).join('')}</div>`;
  
  // Streaks come from real post/comment dates, so they're the same on every device
  const today = dayIndex(new Date());
  const daysByUser = activityDaysByUser();
  const knownUsers = getKnownUsers();
  const streaks = Object.entries(daysByUser).map(([k, set]) => ({
    user: knownUsers.find(n => normUser(n) === k) || k,
    best: bestStreakInWindow(set, today),
    current: currentStreakFromDays(set, today)
  })).filter(x => x.best > 0).sort((a, b) => b.best - a.best || b.current - a.current).slice(0, 3);
  document.getElementById('streakLeaderboard').innerHTML = `
    <div class="sidebar-card">
      <b style="color: #d35400;">👑 Top Streaks</b> <span class="trend-stats" style="display:inline">· last ${ACTIVITY_WINDOW_DAYS} days</span><br>
      ${streaks.map((s, i) => `<div class="sidebar-item" onclick="setFilter('author',${jsArg(s.user)})">${i===0?'👑':i===1?'🔥':'✨'} ${escapeHtml(s.user)} — <b>${s.best} ${s.best === 1 ? 'Day' : 'Days'}</b>${s.current > 0 ? `<span class="trend-stats">🔥 ${s.current}-day streak going now</span>` : ''}</div>`).join('') || '<div style="color:#888; font-size:11px; padding:4px 0;">No active family streaks yet!</div>'}
    </div>
  `;

  const hCounts = {};
  const countTags = text => ((text || "").match(/#(\w+)/g) || []).forEach(t => { const ct = t.toLowerCase().trim(); hCounts[ct] = (hCounts[ct]||0)+1; });
  allPosts.forEach(p => {
    countTags(p.message);
    (p.comments || []).forEach(c => countTags(c.text));
  });
  const topTags = Object.entries(hCounts).sort((a,b) => b[1] - a[1]).slice(0, 5);
  document.getElementById('hashtags').innerHTML = `<div class="sidebar-card"><b>#️⃣ Top Tags</b> <span class="trend-stats" style="display:inline">· all time</span><div style="display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px;">${topTags.map(([tag, count]) => `<div class="sidebar-item" style="background: #f0f2f5; padding: 5px 10px; border-radius: 15px; font-size: 12px; cursor: pointer;" onclick="setFilter('hashtag',${jsArg(tag)})"><span style="color:var(--gb-hover); font-weight:bold;">${escapeHtml(tag)}</span> <span style="color:#888; font-size: 10px;">${count}</span></div>`).join('') || 'None'}</div></div>`;
}

function playYouTube(el, videoId) {
  el.innerHTML = `<iframe src="https://www.youtube.com/embed/${videoId}?autoplay=1" style="position:absolute;top:0;left:0;width:100%;height:100%;" frameborder="0" allow="autoplay; encrypted-media" allowfullscreen></iframe>`;
  el.onclick = null;
}

function openGifPicker() {
  document.getElementById('gifModal').style.display = 'flex';
  document.getElementById('gifSearch').value = '';
  loadTrendingGifs();
}

function closeGifPicker() {
  document.getElementById('gifModal').style.display = 'none';
}

function debouncedGifSearch(query) {
  clearTimeout(gifSearchTimer);
  gifSearchTimer = setTimeout(() => {
    query.trim() ? searchGiphy(query.trim()) : loadTrendingGifs();
  }, 400);
}

async function loadTrendingGifs() {
  const grid = document.getElementById('gifGrid');
  grid.innerHTML = '<div style="grid-column:1/-1; text-align:center; padding:20px; color:#888;">Loading...</div>';
  try {
    const res = await fetch(`https://api.giphy.com/v1/gifs/trending?api_key=${GIPHY_API_KEY}&limit=21&rating=g`);
    const data = await res.json();
    renderGifGrid(data.data);
  } catch { grid.innerHTML = '<div style="grid-column:1/-1; text-align:center; padding:20px; color:#e74c3c;">Could not load GIFs.</div>'; }
}

async function searchGiphy(query) {
  const grid = document.getElementById('gifGrid');
  grid.innerHTML = '<div style="grid-column:1/-1; text-align:center; padding:20px; color:#888;">Searching...</div>';
  try {
    const res = await fetch(`https://api.giphy.com/v1/gifs/search?api_key=${GIPHY_API_KEY}&q=${encodeURIComponent(query)}&limit=21&rating=g`);
    const data = await res.json();
    renderGifGrid(data.data);
  } catch { grid.innerHTML = '<div style="grid-column:1/-1; text-align:center; padding:20px; color:#e74c3c;">Search failed.</div>'; }
}

function renderGifGrid(gifs) {
  const grid = document.getElementById('gifGrid');
  if (!gifs || !gifs.length) { grid.innerHTML = '<div style="grid-column:1/-1; text-align:center; padding:20px; color:#888;">No GIFs found.</div>'; return; }
  grid.innerHTML = gifs.map(g =>
    `<img src="${escapeHtml(g.images.fixed_height_small.url)}" class="gif-item" onclick="selectGif(${jsArg(g.images.fixed_height.url)})" loading="lazy">`
  ).join('');
}

function selectGif(gifUrl) {
  if (processedBase64Images.length < 4) {
    processedBase64Images.push(gifUrl);
    updateImagePreviewStrip();
  }
  closeGifPicker();
}

function scrollToPost(id) {
  if (filterVal || document.getElementById('searchBar').value) {
    filterVal = null; filterType = null;
    document.getElementById('searchBar').value = '';
    render();
  }
  performScroll(id);
}
function performScroll(id, attempt = 0) {
  const el = document.getElementById(`post-${id}`);
  if (el) {
    requestAnimationFrame(() => window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 70, behavior: 'smooth' }));
    el.classList.add('highlight-card');
    setTimeout(() => el.classList.remove('highlight-card'), 2500);
    return;
  }
  // Show enough posts to include it, but give up if it doesn't exist (avoids an endless loop)
  const idx = getFilteredPosts().findIndex(p => p.rowIndex === id);
  if (idx === -1 || attempt > 0) return;
  postsToShow = Math.max(postsToShow, idx + 5);
  render();
  performScroll(id, attempt + 1);
}

function updateImagePreviewStrip() {
  const strip = document.getElementById('imagePreviewStrip');
  const addBtn = document.getElementById('addAnotherPhotoBtn');
  if (!strip) return;
  strip.innerHTML = processedBase64Images.map((src, i) =>
    `<div class="img-thumb-wrap">
       <img src="${escapeHtml(src)}" class="img-thumb">
       <button class="img-thumb-remove" onclick="removePostImage(${i})">×</button>
     </div>`
  ).join('');
  strip.style.display = processedBase64Images.length ? 'flex' : 'none';
  if (addBtn) addBtn.style.display = processedBase64Images.length > 0 && processedBase64Images.length < 4 ? 'inline-block' : 'none';
}

function removePostImage(index) {
  processedBase64Images.splice(index, 1);
  updateImagePreviewStrip();
}

function carouselMove(rowIndex, dir) {
  const car = document.getElementById(`carousel-${rowIndex}`);
  const slides = car.querySelectorAll('.carousel-slide');
  const dots = car.querySelectorAll('.car-dot');
  let idx = (parseInt(car.dataset.idx) + dir + slides.length) % slides.length;
  car.dataset.idx = idx;
  slides.forEach((s, i) => s.classList.toggle('active', i === idx));
  dots.forEach((d, i) => d.classList.toggle('active', i === idx));
}

function carouselGo(rowIndex, idx) {
  const car = document.getElementById(`carousel-${rowIndex}`);
  car.dataset.idx = idx;
  car.querySelectorAll('.carousel-slide').forEach((s, i) => s.classList.toggle('active', i === idx));
  car.querySelectorAll('.car-dot').forEach((d, i) => d.classList.toggle('active', i === idx));
}

async function upload() {
  const user = document.getElementById('user').value.trim();
  const msg = document.getElementById('msg').value.trim();
  if(!msg) return alert("Write something first!");
  const postBtn = document.getElementById('postBtn');
  postBtn.innerText = "⏳ Uploading...";
  postBtn.disabled = true;
  
  try {
    const result = await apiPost({ action: 'post', message: msg, images: processedBase64Images });
    if (!result.ok) throw new Error(result.error || 'post failed');

    document.getElementById('msg').value = ""; document.getElementById('file').value = "";
    processedBase64Images = []; updateImagePreviewStrip();
    postBtn.innerText = "✨ Finalizing post...";
    await loadFeed(); 
  } catch(e) { console.error("Upload failed:", e); alert("Post creation failed. Please try again."); } finally { postBtn.innerText = "Post Update"; postBtn.disabled = false; }
}

async function compressImage(file) {
  return new Promise(res => {
    const r = new FileReader(); r.readAsDataURL(file);
    r.onload = (e) => {
      const i = new Image(); i.src = e.target.result;
      i.onload = () => {
        // Center-crop to a square instead of squashing the whole photo into one
        const c = document.createElement('canvas'); const m = 400;
        const side = Math.min(i.width, i.height);
        const out = Math.min(side, m);
        c.width = out; c.height = out;
        c.getContext('2d').drawImage(i, (i.width - side) / 2, (i.height - side) / 2, side, side, 0, 0, out, out);
        res(c.toDataURL('image/jpeg', 0.8));
      };
    };
  });
}

function normUser(name) { return (name || '').trim().toLowerCase(); }
function sameUser(a, b) { return normUser(a) === normUser(b); }
function ciKey(obj, key) {
  const target = normUser(key);
  const found = Object.keys(obj).find(k => normUser(k) === target);
  return found !== undefined ? found : key;
}
function ciLookup(obj, key) { return obj[ciKey(obj, key)]; }
function canonicalUser(name) {
  const b = ciKey(allBios, name);
  if (b !== name) return b;
  return ciKey(allAvatars, name);
}

function getPostImages(post) {
  if (Array.isArray(post.images) && post.images.length) return post.images;
  const v = post.image || "";
  if (!v) return [];
  try { const parsed = JSON.parse(v); return Array.isArray(parsed) ? parsed : [v]; }
  catch { return [v]; }
}

function normalizeLikes(data) {
  if (!data) return {};
  if (Array.isArray(data)) { const o = {}; data.forEach(n => { if (n) o[String(n)] = '❤️'; }); return o; }
  if (typeof data === 'object') return data;
  return {};
}

async function apiCall(action, rowIndex, event, emoji) {
  const user = document.getElementById('user').value.trim();
  if(!user) return;

  const p = allPosts.find(x => x.rowIndex === rowIndex);
  if (!p) return;
  const postEl = document.getElementById(`post-${rowIndex}`);

  if(action==='like') {
    const em = emoji || '❤️';
    const reactions = normalizeLikes(p.likes);
    const reactionKey = ciKey(reactions, user);
    const wasReacted = reactions[reactionKey] === em;
    if (wasReacted) { delete reactions[reactionKey]; } else { reactions[reactionKey] = em; }
    p.likes = reactions;
    if (postEl) {
      postEl.querySelectorAll('.reaction-btn').forEach(btn => {
        const bEm = btn.dataset.emoji;
        const cnt = Object.values(reactions).filter(e=>e===bEm).length;
        btn.className = 'reaction-btn' + (reactions[reactionKey]===bEm ? ' active' : '');
        btn.innerHTML = bEm + (cnt > 0 ? ` <span class='rxn-count'>${cnt}</span>` : '');
        if (bEm === em && !wasReacted) { btn.classList.add('pop'); setTimeout(() => btn.classList.remove('pop'), 120); }
      });
      const container = postEl.querySelector('.liked-by-container'); const listSpan = postEl.querySelector('.liked-by-list');
      if (container && listSpan) { if (Object.keys(reactions).length > 0) { listSpan.innerHTML = reactionNamesHTML(reactions); container.style.display = 'block'; } else { container.style.display = 'none'; } }
    }
    if (!wasReacted && event) { const u = document.createElement('div'); u.className='unicorn-pop'; u.textContent=em; u.style.left=event.clientX+'px'; u.style.top=event.clientY+'px'; document.body.appendChild(u); setTimeout(()=>u.remove(), 1500); }

    apiPost({ action, rowIndex, emoji: em }).then(warnIfNotSaved, warnIfNotSaved);
  } else if (action === 'comment') {
    const input = document.getElementById(`c-${rowIndex}`); if(!input || !input.value.trim()) return; const txt = input.value.trim();
    const newCommentObj = { user, text: txt, time: new Date().toISOString() }; p.comments.push(newCommentObj); input.value = ""; 
    if (postEl) { const list = postEl.querySelector('.comments-list'); if (list) { list.insertAdjacentHTML('beforeend', renderCommentHTML(newCommentObj, rowIndex, p.comments.length - 1)); } }
    
    apiPost({ action, rowIndex, text: txt }).then(warnIfNotSaved, warnIfNotSaved);
  }
}

// iPhone/iPad Safari only allows the share sheet right after a tap, and building the card
// takes longer than that. So Share builds the card into a preview first; the preview's own
// "Share" button is a fresh tap that can open the share sheet with the image.
let pendingShare = null; // { file, text, url, canvas, rowIndex }

async function sharePost(rowIndex, event) {
  const post = allPosts.find(p => p.rowIndex === rowIndex);
  if (!post) return;
  const btn = event.target;
  const originalText = btn.innerText;
  btn.innerText = "⏳ Preparing...";
  btn.disabled = true;

  const shareUrl = `https://karrotz26-rgb.github.io/Gooldbook/?post=${rowIndex}`;
  const shareText = `🦄 ${post.user} on theGooldbook:\n"${(post.message || '').substring(0, 120)}"`;
  pendingShare = { file: null, text: shareText, url: shareUrl, canvas: null, rowIndex };
  openShareModal(null);

  const amShareMatch = (post.message || "").match(/https?:\/\/music\.apple\.com\/[^\s"<>]+/);
  const postReactions = normalizeLikes(post.likes);
  const names = Object.keys(postReactions).length > 0
    ? Object.entries(postReactions).map(([n, e]) => `${n} ${e}`).join(', ') : '';

  const imgs = getPostImages(post);
  const carEl = document.getElementById(`carousel-${rowIndex}`);
  const activeIdx = carEl ? parseInt(carEl.dataset.idx || 0) : 0;
  const targetImageUrl = imgs[activeIdx] || "";

  const renderFrame = document.createElement('div');
  renderFrame.style.cssText = `position:fixed;left:-9999px;top:0;width:400px;background:#ffffff;padding:24px;border-radius:12px;font-family:system-ui,-apple-system,sans-serif;color:#1c1e21;box-sizing:border-box;`;

  try {
    const [safeBase64Image, linkPreviewShareHTML, allCommentsHTML] = await Promise.all([
      Promise.race([
        base64CacheProxy(targetImageUrl),
        new Promise(res => setTimeout(() => res(""), 4000))
      ]),
      buildLinkPreviewShareHTML(post, amShareMatch),
      Promise.resolve(post.comments.slice(0, 3).map(c =>
        `<div style="background:#f0f2f5;padding:8px;border-radius:8px;margin-top:5px;font-size:13px;text-align:left;"><b>${escapeHtml(c.user)}</b>: ${escapeHtml(c.text)}${commentReactionSummary(c) ? `<div style="margin-top:4px;font-size:11px;color:#65676b;">${commentReactionSummary(c)}</div>` : ''}</div>`
      ).join(''))
    ]);

    renderFrame.innerHTML = `
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:15px;">
        <div style="width:36px;height:36px;border-radius:50%;background:#3b5998;display:flex;align-items:center;justify-content:center;font-size:18px;color:white;">🦄</div>
        <div><div style="font-weight:bold;color:#3b5998;">${escapeHtml(post.user)}</div><div style="font-size:11px;color:#888;">theGooldbook 🦄</div></div>
      </div>
      <div style="font-size:15px;margin-bottom:15px;line-height:1.4;color:#1c1e21;">${escapeHtml(post.message)}</div>
      ${safeBase64Image ? `<img src="${safeBase64Image}" style="width:100%;aspect-ratio:1/1;object-fit:cover;border-radius:8px;margin-bottom:10px;display:block;">` : ''}
      <div style="border-top:2px solid #f0f2f5;padding-top:12px;margin-top:5px;">
        <div style="display:flex;gap:15px;font-size:14px;font-weight:bold;color:#65676b;margin-bottom:4px;">
          <span>❤️ ${totalReactionCount(post)} Reactions</span>
          <span>💬 ${post.comments.length} Comments</span>
        </div>
        ${names ? `<div style="font-size:11px;color:#888;margin-bottom:10px;">Reacted: <b>${escapeHtml(names)}</b></div>` : ''}
      </div>
      ${amShareMatch ? `<div style="margin-top:10px;padding:10px 12px;background:linear-gradient(135deg,#fc3c44,#c90a31);border-radius:10px;display:flex;align-items:center;gap:10px;"><span style="font-size:26px;">🎵</span><div><div style="color:white;font-weight:bold;font-size:13px;">Apple Music</div><div style="color:rgba(255,255,255,0.8);font-size:11px;word-break:break-all;">${escapeHtml(amShareMatch[0].replace('https://music.apple.com/','').split('?')[0].split('/').slice(0,3).join(' · '))}</div></div></div>` : ''}
      ${linkPreviewShareHTML}
      <div style="margin-top:10px;">${allCommentsHTML}</div>
      <div style="margin-top:15px;border-top:1px dashed #ccc;padding-top:8px;font-size:10px;color:#aaa;text-align:center;font-weight:bold;">SHARED VIA THEGOOLDBOOK 🦄</div>`;

    document.body.appendChild(renderFrame);
    const canvas = await Promise.race([
      html2canvas(renderFrame, {
        useCORS: true, allowTaint: false, scale: 2, backgroundColor: "#ffffff", logging: false, width: 400,
        // Only copy the card itself, not the whole feed (much faster on phones)
        ignoreElements: el => !(el === renderFrame || renderFrame.contains(el) || el.contains(renderFrame))
      }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('html2canvas timeout')), 12000))
    ]);
    const imageBlob = await new Promise(r => canvas.toBlob(r, 'image/png'));
    if (!imageBlob) throw new Error('empty card');
    if (pendingShare && pendingShare.rowIndex === rowIndex) {
      pendingShare.canvas = canvas;
      pendingShare.file = new File([imageBlob], `Gooldbook_${rowIndex}.png`, { type: 'image/png' });
      openShareModal(canvas.toDataURL('image/png'));
    }
  } catch (e) {
    console.warn('Share card failed', e);
    if (pendingShare && pendingShare.rowIndex === rowIndex) openShareModal('');
  } finally {
    if (document.body.contains(renderFrame)) document.body.removeChild(renderFrame);
    btn.innerText = originalText;
    btn.disabled = false;
  }
}

// imgSrc: null = still preparing, '' = card failed (link sharing still works), data URL = ready
function openShareModal(imgSrc) {
  const slot = document.getElementById('shareCardSlot');
  const shareBtn = document.getElementById('shareCardBtn');
  if (imgSrc === null) {
    slot.innerHTML = '<div class="share-card-wait">⏳ Making your share card…</div>';
    shareBtn.disabled = true; shareBtn.textContent = '📤 Share';
  } else if (imgSrc === '') {
    slot.innerHTML = `<div class="share-card-wait">Couldn't make the picture this time.<br>You can still share the link.</div>`;
    shareBtn.disabled = false; shareBtn.textContent = '📤 Share link';
  } else {
    slot.innerHTML = `<img src="${imgSrc}" class="share-card-img" alt="Share card">`;
    shareBtn.disabled = false; shareBtn.textContent = '📤 Share';
  }
  document.getElementById('shareLinkBtn').textContent = '🔗 Copy link';
  document.getElementById('shareModal').style.display = 'flex';
}

function closeShareModal() {
  document.getElementById('shareModal').style.display = 'none';
  pendingShare = null;
}

// Runs straight from a tap, so Safari allows the share sheet
async function shareCardNow() {
  const ps = pendingShare;
  if (!ps) return;
  try {
    if (ps.file && navigator.canShare && navigator.canShare({ files: [ps.file] })) {
      // The card already shows the post, so send the picture plus a link back to it
      await navigator.share({ files: [ps.file], text: ps.url });
    } else if (navigator.share) {
      await navigator.share({ title: 'theGooldbook 🦄', url: ps.url });
    } else if (ps.canvas) {
      shareDownload(ps.canvas, ps.rowIndex);
    } else {
      return shareLinkNow(document.getElementById('shareLinkBtn'));
    }
    closeShareModal();
  } catch (e) {
    if (e.name === 'AbortError') return; // they closed the share sheet; keep the preview open
    if (ps.canvas) shareDownload(ps.canvas, ps.rowIndex);
    else shareLinkNow(document.getElementById('shareLinkBtn'));
  }
}

async function shareLinkNow(btn) {
  const url = pendingShare ? pendingShare.url : '';
  if (!url) return;
  try {
    await navigator.clipboard.writeText(url);
    btn.textContent = '✅ Copied!';
  } catch {
    alert(`Post link:\n${url}`);
  }
}

function shareDownload(canvas, rowIndex) {
  const a = document.createElement('a');
  a.href = canvas.toDataURL('image/png');
  a.download = `Gooldbook_${rowIndex}.png`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

async function applyImageCropAndFilter() {
  if (!activeCropperInstance) return;
  
  const saveBtn = document.getElementById('applyCropBtn');
  const originalBtnText = saveBtn.innerText;
  saveBtn.innerText = "🧠 AI Processing...";
  saveBtn.disabled = true;

  const croppedCanvas = activeCropperInstance.getCroppedCanvas({ width: 800, height: 800 });
  const outputCanvas = document.createElement('canvas');
  outputCanvas.width = 800;
  outputCanvas.height = 800;
  const outContext = outputCanvas.getContext('2d');
  
  let segmenter = null;
  if (chosenFilterStyleName === 'aiportrait') {
    segmenter = await withTimeout(loadSelfieSegmentation(), 20000).catch(() => null);
    if (!segmenter) showNotif("AI Portrait couldn't load — saved without the background blur.");
  }

  if (segmenter) {
    outContext.drawImage(croppedCanvas, 0, 0, 800, 800);

    await withTimeout(new Promise((resolve, reject) => {
      segmenter.onResults((results) => {
        // Creamy background blur: shrink and enlarge in halving steps (works on iOS — no ctx.filter needed)
        const blurC = stepBlur(results.image, 800, 25);
        const blurCtx = blurC.getContext('2d');

        // Slightly dim and desaturate background via pixel manipulation
        const bgData = blurCtx.getImageData(0, 0, 800, 800);
        const bgPx = bgData.data;
        for (let j = 0; j < bgPx.length; j += 4) {
          const lum = bgPx[j]*0.299 + bgPx[j+1]*0.587 + bgPx[j+2]*0.114;
          bgPx[j]   = Math.min(255, (lum + (bgPx[j]   - lum) * 0.65) * 0.82);
          bgPx[j+1] = Math.min(255, (lum + (bgPx[j+1] - lum) * 0.65) * 0.82);
          bgPx[j+2] = Math.min(255, (lum + (bgPx[j+2] - lum) * 0.65) * 0.82);
        }
        blurCtx.putImageData(bgData, 0, 0);

        // Segmentation mask (confidence in the alpha channel)
        const maskC = document.createElement('canvas');
        maskC.width = 800; maskC.height = 800;
        const maskCtx = maskC.getContext('2d');
        maskCtx.imageSmoothingEnabled = true;
        maskCtx.imageSmoothingQuality = 'high';
        maskCtx.drawImage(results.segmentationMask, 0, 0, 800, 800);
        // Soften the mask so its edge is smooth instead of stair-stepped, and small stray specks fade out
        const maskPx = stepBlur(maskC, 800, 100).getContext('2d').getImageData(0, 0, 800, 800).data;

        // Get sharp original image pixels
        const origC = document.createElement('canvas');
        origC.width = 800; origC.height = 800;
        origC.getContext('2d').drawImage(results.image, 0, 0, 800, 800);
        const origPx = origC.getContext('2d').getImageData(0, 0, 800, 800).data;

        // Blend: person=sharp original, background=blurred
        const outData = outContext.createImageData(800, 800);
        const op = outData.data;
        for (let j = 0; j < op.length; j += 4) {
          // The model's confidence (1=person, 0=background) is in the mask's ALPHA channel; red is
          // 255 wherever confidence is above zero, which made the cut-out too big and hard-edged.
          // Re-tighten the softened edge into a short feather centred on 50% confidence.
          const m = Math.min(1, Math.max(0, (maskPx[j + 3] / 255 - 0.3) / 0.4));
          const a = m * m * (3 - 2 * m);
          op[j]   = origPx[j]   * a + bgPx[j]   * (1 - a);
          op[j+1] = origPx[j+1] * a + bgPx[j+1] * (1 - a);
          op[j+2] = origPx[j+2] * a + bgPx[j+2] * (1 - a);
          op[j+3] = 255;
        }
        outContext.putImageData(outData, 0, 0);

        // Vignette
        const vig = outContext.createRadialGradient(400, 400, 180, 400, 400, 580);
        vig.addColorStop(0, 'rgba(0,0,0,0)');
        vig.addColorStop(1, 'rgba(0,0,0,0.3)');
        outContext.fillStyle = vig;
        outContext.fillRect(0, 0, 800, 800);

        resolve();
      });
      Promise.resolve(segmenter.send({ image: croppedCanvas })).catch(reject);
    }), 20000).catch(() => {
      // Model hung or failed: keep the plain crop that's already drawn
      outContext.drawImage(croppedCanvas, 0, 0, 800, 800);
      showNotif("AI Portrait timed out — saved without the background blur.");
    });
  } else if (chosenFilterStyleName === 'anseladams') {
    outContext.drawImage(croppedCanvas, 0, 0, 800, 800);
    applyAnselAdams(outContext, outputCanvas);
  } else {
    outContext.drawImage(croppedCanvas, 0, 0, 800, 800);
    const imgData = outContext.getImageData(0, 0, 800, 800);
    const pixels = imgData.data;
    
    const leakCenterY = Math.floor(Math.random() * 400) + 200;
    
    for (let i = 0; i < pixels.length; i += 4) {
      let r = pixels[i];
      let g = pixels[i + 1];
      let b = pixels[i + 2];
      
      const currentPixelIndex = i / 4;
      const rowY = Math.floor(currentPixelIndex / 800);
      const colX = currentPixelIndex % 800;
      let modificationAmount = 0;

      if (chosenFilterStyleName === 'film1982') {
        // Warm color matrix
        let tr = (r * 0.42) + (g * 0.73) + (b * 0.22);
        let tg = (r * 0.35) + (g * 0.64) + (b * 0.18);
        let tb = (r * 0.26) + (g * 0.48) + (b * 0.12);
        r = (tr * 0.45 + r * 0.55) * 1.15;
        g = (tg * 0.45 + g * 0.55) * 1.05;
        b = (tb * 0.45 + b * 0.55) * 0.95;

        // Lift blacks — film never goes pure black
        r = r * 0.91 + 18;
        g = g * 0.91 + 13;
        b = b * 0.91 + 8;

        // Split toning: amber warmth in shadows, cool back off in highlights
        const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
        if (lum < 0.55) {
          const shadow = (0.55 - lum) * 1.8;
          r += shadow * 14;
          g += shadow * 4;
          b -= shadow * 6;
        } else {
          const hi = (lum - 0.55) * 0.8;
          r -= hi * 6;
          b += hi * 8;
        }

        // Midtone-weighted grain (strongest in midtones, fades at pure shadows/highlights)
        const midFactor = Math.max(0, 1 - Math.abs(lum - 0.45) * 2.2);
        const grain = (Math.random() - 0.5) * 30 * midFactor;
        r += grain;
        g += grain * 0.9;
        b += grain * 0.75;

        // Left-edge light leak
        if (colX < 280) {
          const leakIntensity = (1 - (colX / 280)) * 65;
          const verticalDistanceFactor = Math.abs(rowY - leakCenterY) / 400;
          if (verticalDistanceFactor < 1) {
            const localizedFalloff = Math.cos(verticalDistanceFactor * Math.PI / 2);
            r += leakIntensity * localizedFalloff * 1.3;
            g += leakIntensity * localizedFalloff * 0.5;
          }
        }

        // Vignette — darken corners like a lens
        const dx = (colX - 400) / 400;
        const dy = (rowY - 400) / 400;
        const vign = 1 - Math.min(1, (dx * dx + dy * dy) * 0.72);
        r *= vign;
        g *= vign;
        b *= vign;
      } 
      else if (chosenFilterStyleName === 'cyberpunk') {
        // hue-rotate(140deg) — W3C color matrix
        const hr = r * (-0.5269) + g * 0.8031 + b * 0.7237;
        const hg = r * 0.4681   + g * 0.5867  + b * (-0.0548);
        const hb = r * (-0.1297) + g * 1.7223  + b * (-0.5926);
        // saturate(1.8) via luminance boost
        const lh = hr * 0.299 + hg * 0.587 + hb * 0.114;
        r = lh + (hr - lh) * 1.8;
        g = lh + (hg - lh) * 1.8;
        b = lh + (hb - lh) * 1.8;
        // brightness(0.9) then contrast(1.3)
        r = (r * 0.9 - 127.5) * 1.3 + 127.5;
        g = (g * 0.9 - 127.5) * 1.3 + 127.5;
        b = (b * 0.9 - 127.5) * 1.3 + 127.5;
      }
      else if (chosenFilterStyleName === 'vhs90s') {
        // saturate(1.3) via luminance boost
        const lv = r * 0.299 + g * 0.587 + b * 0.114;
        r = lv + (r - lv) * 1.3;
        g = lv + (g - lv) * 1.3;
        b = lv + (b - lv) * 1.3;
        // brightness(1.05) then contrast(1.1)
        r = (r * 1.05 - 127.5) * 1.1 + 127.5;
        g = (g * 1.05 - 127.5) * 1.1 + 127.5;
        b = (b * 1.05 - 127.5) * 1.1 + 127.5;
        // scanlines + grain
        if (rowY % 4 === 0) modificationAmount -= 20;
        modificationAmount += (Math.random() - 0.5) * 8;
      } 
      else if (chosenFilterStyleName === 'technopunk') {
        // Dark, high-contrast black & white base
        let v = r * 0.299 + g * 0.587 + b * 0.114;
        v = (v * 0.85 - 127.5) * 1.7 + 127.5;
        v = Math.min(255, Math.max(0, v));
        // Neon colour sweeps cyan → electric purple → hot pink across the photo
        const t = (colX + rowY) / 1600;
        let nr, ng, nb;
        if (t < 0.5) { const u = t * 2; nr = 140 * u; ng = 240 - 200 * u; nb = 255; }
        else { const u = (t - 0.5) * 2; nr = 140 + 115 * u; ng = 40 - 40 * u; nb = 255 - 65 * u; }
        // Shadows stay black; the brighter a pixel, the more it glows neon
        const lit = Math.min(1, Math.max(0, (v - 35) / 120));
        const glow = lit * lit * (3 - 2 * lit);
        const boost = Math.min(1.05, 0.5 + 0.75 * (v / 255)); // capped so highlights stay coloured, not white
        r = v * (1 - glow) + nr * boost * glow;
        g = v * (1 - glow) + ng * boost * glow;
        b = v * (1 - glow) + nb * boost * glow;
        if (rowY % 5 === 0) { r *= 0.7; g *= 0.7; b *= 0.7; } // scanlines
        modificationAmount = (Math.random() - 0.5) * 10;       // grain
      }

      pixels[i]     = Math.min(255, Math.max(0, r + modificationAmount));     
      pixels[i + 1] = Math.min(255, Math.max(0, g + modificationAmount)); 
      pixels[i + 2] = Math.min(255, Math.max(0, b + modificationAmount)); 
    }
    outContext.putImageData(imgData, 0, 0);
    if (chosenFilterStyleName === 'technopunk') {
      // Soft neon bloom: a blurred copy of the image screened back over itself
      const bloom = document.createElement('canvas');
      bloom.width = 80; bloom.height = 80;
      bloom.getContext('2d').drawImage(outputCanvas, 0, 0, 80, 80);
      outContext.save();
      outContext.globalCompositeOperation = 'screen';
      outContext.globalAlpha = 0.7;
      outContext.imageSmoothingEnabled = true;
      outContext.drawImage(bloom, 0, 0, 800, 800);
      outContext.restore();
    }
  }
  
  if (processedBase64Images.length < 4) {
    processedBase64Images.push(outputCanvas.toDataURL('image/jpeg', 0.85));
  }
  updateImagePreviewStrip();
  saveBtn.innerText = originalBtnText;
  saveBtn.disabled = false;
  document.getElementById('cropModal').style.display = 'none';
  if(activeCropperInstance) activeCropperInstance.destroy();
  activeCropperInstance = null;
}

// Black & white in the style of Ansel Adams: a red-filter mix (darker skies), the full tonal
// range from true black to true white, extra local contrast for texture, and a gentle S-curve
// Blur by shrinking to minSize in halving steps, then enlarging back the same way
function stepBlur(src, size, minSize) {
  let cur = src, w = size;
  const draw = (img, to) => {
    const c = document.createElement('canvas');
    c.width = c.height = to;
    const x = c.getContext('2d');
    x.imageSmoothingEnabled = true;
    x.imageSmoothingQuality = 'high';
    x.drawImage(img, 0, 0, to, to);
    return c;
  };
  while (w / 2 >= minSize) { w = Math.round(w / 2); cur = draw(cur, w); }
  while (w < size) { w = Math.min(size, w * 2); cur = draw(cur, w); }
  return cur;
}

function applyAnselAdams(ctx, canvas) {
  const W = canvas.width, H = canvas.height;
  const img = ctx.getImageData(0, 0, W, H);
  const px = img.data;
  const n = W * H;
  const gray = new Float32Array(n);
  const hist = new Uint32Array(256);
  for (let i = 0, j = 0; j < n; i += 4, j++) {
    // Like shooting through a red filter: blues (skies) go darker, warm tones lighter
    const v = Math.min(255, px[i] * 0.55 + px[i + 1] * 0.38 + px[i + 2] * 0.07);
    gray[j] = v;
    hist[v | 0]++;
  }
  // Stretch so the darkest 0.5% is black and the brightest 0.5% is white
  const cut = n * 0.005;
  let lo = 0, hi = 255, acc = 0;
  for (let k = 0; k < 256; k++) { acc += hist[k]; if (acc > cut) { lo = k; break; } }
  acc = 0;
  for (let k = 255; k >= 0; k--) { acc += hist[k]; if (acc > cut) { hi = k; break; } }
  const range = Math.max(1, hi - lo);
  for (let j = 0; j < n; j++) gray[j] = Math.min(255, Math.max(0, (gray[j] - lo) * 255 / range));

  // Blurred copy (shrink then enlarge) for local contrast
  const g = document.createElement('canvas'); g.width = W; g.height = H;
  const gctx = g.getContext('2d');
  const gimg = gctx.createImageData(W, H);
  for (let i = 0, j = 0; j < n; i += 4, j++) { gimg.data[i] = gimg.data[i + 1] = gimg.data[i + 2] = gray[j]; gimg.data[i + 3] = 255; }
  gctx.putImageData(gimg, 0, 0);
  const small = document.createElement('canvas'); small.width = 50; small.height = 50;
  small.getContext('2d').drawImage(g, 0, 0, 50, 50);
  const blur = document.createElement('canvas'); blur.width = W; blur.height = H;
  const bctx = blur.getContext('2d');
  bctx.imageSmoothingEnabled = true; bctx.imageSmoothingQuality = 'high';
  bctx.drawImage(small, 0, 0, W, H);
  const bl = bctx.getImageData(0, 0, W, H).data;

  for (let i = 0, j = 0; j < n; i += 4, j++) {
    let v = gray[j] + (gray[j] - bl[i]) * 0.6;           // local contrast
    let x = Math.min(1, Math.max(0, v / 255));
    x = x < 0.5 ? 0.5 * Math.pow(2 * x, 1.35) : 1 - 0.5 * Math.pow(2 * (1 - x), 1.35); // S-curve
    const out = Math.round(x * 255);
    px[i] = px[i + 1] = px[i + 2] = out;
  }
  ctx.putImageData(img, 0, 0);
}

function timeAgo(d) {
  if (!d || isNaN(new Date(d))) return ""; 
  const dateObj = new Date(d); 
  const diffMs = Date.now() - dateObj.getTime(); 
  const seconds = Math.floor(diffMs / 1000); 
  if (seconds < 60) return "just now";
  const intervals = { yr: 31536000, mo: 2592000, d: 86400, h: 3600, m: 60 };
  if (seconds >= intervals.mo) { return `${String(dateObj.getMonth() + 1).padStart(2, '0')}/${String(dateObj.getDate()).padStart(2, '0')}/${String(dateObj.getFullYear()).slice(-2)}`; }
  for (let key in intervals) { const counter = Math.floor(seconds / intervals[key]); if (counter > 0) return counter + key; } 
  return "just now";
}



// ---- @mention notifications ----

function mentionsSeenKey(me) { return `gb_mentions_seen_${normUser(me)}`; }

// "@Steven B.", "@StevenB." and "@Steven" all count as mentioning "Steven B."
function mentionsUser(text, me) {
  if (!text || !me || !text.includes('@')) return false;
  const full = normUser(me);
  const aliases = new Set([full, full.replace(/\s+/g, '')]);
  const first = full.split(/\s+/)[0];
  if (first.length >= 3) aliases.add(first);
  return [...aliases].some(a => new RegExp('@' + escapeRegex(a) + '(?![\\w])', 'i').test(text));
}

function collectMentions(posts, me) {
  const found = [];
  posts.forEach(p => {
    if (!sameUser(p.user, me) && mentionsUser(p.message, me)) {
      found.push({ rowIndex: p.rowIndex, by: p.user, text: p.message, time: p.timestamp, kind: 'post' });
    }
    (p.comments || []).forEach(c => {
      if (!sameUser(c.user, me) && mentionsUser(c.text, me)) {
        found.push({ rowIndex: p.rowIndex, by: c.user, text: c.text, time: commentTime(c) || p.timestamp, kind: 'comment' });
      }
    });
  });
  return found.sort((a, b) => new Date(b.time) - new Date(a.time));
}

let currentMentions = [];

// Refreshes the bell; shows a banner for mentions not announced yet. Returns true if it showed one.
function updateMentions(isInitialLoad, postsOverride) {
  const me = document.getElementById('user').value.trim();
  const badge = document.getElementById('bellBadge');
  if (!me) { currentMentions = []; badge.style.display = 'none'; return false; }
  currentMentions = collectMentions(postsOverride || allPosts, me);

  const key = mentionsSeenKey(me);
  let seen = localStorage.getItem(key);
  if (seen === null) {
    // First time on this device: start fresh instead of flagging years of history
    seen = new Date().toISOString();
    localStorage.setItem(key, seen);
  }
  const seenMs = new Date(seen).getTime();
  const unseen = currentMentions.filter(m => new Date(m.time).getTime() > seenMs);
  badge.textContent = unseen.length;
  badge.style.display = unseen.length ? 'flex' : 'none';

  const notifiedMs = Math.max(seenMs, new Date(lastNotifiedMentionTime || 0).getTime());
  const fresh = unseen.filter(m => new Date(m.time).getTime() > notifiedMs);
  if (!fresh.length) return false;
  lastNotifiedMentionTime = fresh[0].time;
  const msg = fresh.length === 1
    ? `${fresh[0].by} mentioned you${fresh[0].kind === 'comment' ? ' in a comment' : ''}!`
    : `You were mentioned ${fresh.length} times${isInitialLoad ? ' while you were away' : ''}!`;
  showNotif(msg, () => openMention(fresh[0].rowIndex));
  return true;
}

function toggleMentionsPanel() {
  const panel = document.getElementById('mentionsPanel');
  if (panel.classList.contains('show')) { panel.classList.remove('show'); return; }
  const me = document.getElementById('user').value.trim();
  if (!me) {
    panel.innerHTML = '<div class="mention-item">Enter your name in the post box to see when people tag you.</div>';
  } else {
    const seenMs = new Date(localStorage.getItem(mentionsSeenKey(me)) || 0).getTime();
    panel.innerHTML = `<div class="mention-item" style="font-weight:bold; cursor:default;">🔔 Mentions</div>` + (currentMentions.slice(0, 30).map(m =>
      `<div class="mention-item${new Date(m.time).getTime() > seenMs ? ' unseen' : ''}" onclick="openMention(${m.rowIndex})"><b>${escapeHtml(m.by)}</b> mentioned you${m.kind === 'comment' ? ' in a comment' : ''} · <span style="color:#888">${timeAgo(m.time)}</span><div class="mention-snippet">${escapeHtml(m.text)}</div></div>`
    ).join('') || '<div class="mention-item" style="color:#888">No one has tagged you yet. Tag someone with @ + their name!</div>');
    if (currentMentions.length) localStorage.setItem(mentionsSeenKey(me), new Date(Math.max(Date.now(), new Date(currentMentions[0].time).getTime())).toISOString());
    document.getElementById('bellBadge').style.display = 'none';
  }
  panel.classList.add('show');
}

function openMention(rowIndex) {
  document.getElementById('mentionsPanel').classList.remove('show');
  if (incomingPostsCache && !allPosts.some(p => p.rowIndex === rowIndex)) acceptNewPosts();
  scrollToPost(rowIndex);
}

// Suggests family names after typing "@" in the post box or a reply box
function setupMentionAutocomplete() {
  const box = document.getElementById('mentionSuggest');
  let target = null, matches = [], active = 0;
  const hide = () => { box.classList.remove('show'); target = null; };
  const isMentionField = el => el && (el.id === 'msg' || (el.classList && el.classList.contains('reply-input')));
  const highlight = () => box.querySelectorAll('[data-i]').forEach((d, i) => d.classList.toggle('active', i === active));

  document.addEventListener('input', (e) => {
    const el = e.target;
    if (!isMentionField(el)) return;
    const m = el.value.slice(0, el.selectionStart).match(/(?:^|\s)@([^@\n]{0,20})$/);
    if (!m) return hide();
    const q = normUser(m[1]);
    matches = getKnownUsers().filter(n => normUser(n).startsWith(q) && normUser(n) !== q).slice(0, 5);
    if (!matches.length) return hide();
    target = el; active = 0;
    box.innerHTML = matches.map((n, i) => `<div data-i="${i}">@${escapeHtml(n)}</div>`).join('');
    highlight();
    const r = el.getBoundingClientRect();
    box.style.left = `${Math.max(8, r.left)}px`;
    box.style.top = `${r.bottom + 4}px`;
    box.style.minWidth = `${Math.min(r.width, 240)}px`;
    box.classList.add('show');
  });

  const choose = (i) => {
    if (!target) return;
    const el = target, pos = el.selectionStart;
    const before = el.value.slice(0, pos).replace(/@([^@\n]{0,20})$/, '@' + matches[i] + ' ');
    el.value = before + el.value.slice(pos);
    el.focus();
    el.setSelectionRange(before.length, before.length);
    hide();
  };

  box.addEventListener('pointerdown', (e) => {
    e.preventDefault(); // keep the keyboard open
    const d = e.target.closest('[data-i]');
    if (d) choose(parseInt(d.dataset.i));
  });
  // Capture phase so Enter picks a name instead of sending the reply
  document.addEventListener('keydown', (e) => {
    if (!target || !box.classList.contains('show')) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { active = (active + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length; highlight(); }
    else if (e.key === 'Enter' || e.key === 'Tab') choose(active);
    else if (e.key === 'Escape') hide();
    else return;
    e.preventDefault(); e.stopPropagation();
  }, true);
  document.addEventListener('focusout', (e) => { if (e.target === target) setTimeout(hide, 150); });
  window.addEventListener('scroll', () => { if (target) hide(); }, { passive: true });
}

// ---- Feed interactions ----

function setupReplyEnterKey() {
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    const el = e.target;
    if (!el.classList || !el.classList.contains('reply-input')) return;
    e.preventDefault();
    apiCall('comment', parseInt(el.dataset.row));
  });
}

function setupCarouselSwipe() {
  let startX = 0, startY = 0, car = null;
  document.addEventListener('touchstart', (e) => {
    car = e.touches.length === 1 ? e.target.closest('.carousel') : null;
    if (car) { startX = e.touches[0].clientX; startY = e.touches[0].clientY; }
  }, { passive: true });
  document.addEventListener('touchend', (e) => {
    if (!car) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - startX, dy = t.clientY - startY;
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.5) carouselMove(parseInt(car.dataset.row), dx < 0 ? 1 : -1);
    car = null;
  }, { passive: true });
}

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);
}

// ---- Sign-in ----

function getDeviceId() {
  let id = localStorage.getItem("gb_device");
  if (!id) {
    id = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2);
    localStorage.setItem("gb_device", id);
  }
  return id;
}

function deviceLabel() {
  const ua = navigator.userAgent;
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/Android/.test(ua)) return 'Android';
  if (/Macintosh/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows';
  return 'Browser';
}

function feedUrl(extra = {}) {
  return `${SCRIPT_URL}?${new URLSearchParams({ token: authToken, ...extra })}`;
}

// Every write carries this device's sign-in token; the server decides who you are from it
async function apiPost(body) {
  const res = await fetch(SCRIPT_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ device: deviceLabel(), ...body, token: authToken })
  });
  const data = await res.json();
  if (data.error === 'auth' && authToken) handleSignedOut("Please sign in again.");
  return data;
}

function warnIfNotSaved(result) {
  if (!result || !result.ok) showNotif("That didn't save — check your connection and try again.");
}

function applyAccountInfo(data) {
  if (data.me) {
    currentMe = data.me;
    localStorage.setItem("gb_me", JSON.stringify(currentMe));
    if (document.getElementById('user').value !== currentMe.name) {
      document.getElementById('user').value = currentMe.name;
      renderPostingAs();
    }
  }
  joinRequests = Array.isArray(data.requests) ? data.requests : [];
}

function enterApp() {
  document.getElementById('user').value = currentMe.name;
  document.getElementById('authScreen').style.display = 'none';
  document.getElementById('appMain').style.display = '';
  document.getElementById('navBell').style.display = '';
  renderPostingAs();
  _sidebarCacheRef = null;
  lastNotifiedMentionTime = "";
  if (allPosts.length > 0) { lastFeedSignature = feedSignature({ posts: allPosts }); render(); }
  loadFeed();
}

function renderPostingAs() {
  const name = document.getElementById('user').value;
  document.getElementById('postingAs').innerHTML = name ? `${getAvatarMarkup(name, 'avatar-small')}<span>Posting as <b style="color:var(--gb-blue)">${escapeHtml(name)}</b></span>` : '';
}

async function signOut(everywhere) {
  if (everywhere && !confirm("Sign out on all of your devices? You'll need a new code on each one.")) return;
  try { await apiPost({ action: everywhere ? 'signOutAll' : 'signOut' }); } catch (e) { /* still sign out here */ }
  handleSignedOut(everywhere ? "Signed out on all your devices." : "Signed out.");
}

function handleSignedOut(message) {
  authToken = ""; currentMe = null; joinRequests = [];
  ['gb_token', 'gb_me', 'gb_cache'].forEach(k => localStorage.removeItem(k));
  allPosts = []; allBios = {}; allAvatars = {}; feedVersion = ""; lastFeedSignature = "";
  filterVal = null; filterType = null; incomingPostsCache = null; _sidebarCacheRef = null; editingPost = null;
  document.getElementById('user').value = "";
  document.getElementById('feed').innerHTML = "";
  document.getElementById('navBell').style.display = 'none';
  document.getElementById('mentionsPanel').classList.remove('show');
  showAuthScreen('pick', message ? { type: 'info', text: message } : null);
}

let authState = { step: 'pick', members: null, selected: null, emailHint: '', msg: null, busy: false, join: {} };

function showAuthScreen(step, msg) {
  document.getElementById('appMain').style.display = 'none';
  document.getElementById('authScreen').style.display = 'block';
  const pendingJoin = JSON.parse(localStorage.getItem('gb_join') || 'null');
  authState.step = step || (pendingJoin ? 'waiting' : 'pick');
  authState.msg = msg || null;
  renderAuth();
  if (!authState.members) loadMembers();
}

async function loadMembers() {
  try {
    const res = await fetch(`${SCRIPT_URL}?action=members`);
    const data = await res.json();
    authState.members = data.members || [];
  } catch (e) {
    authState.msg = { type: 'error', text: "Couldn't reach theGooldbook. Check your connection and try again." };
  }
  renderAuth();
}

function memberAvatar(m, size = 44) {
  const colors = ['#3b5998', '#e67e22', '#8e44ad', '#16a085', '#c0392b', '#2c3e50', '#d35400'];
  const initials = m.name.split(/\s+/).map(w => w[0] || '').join('').slice(0, 2).toUpperCase();
  const color = colors[[...m.name].reduce((a, c) => a + c.charCodeAt(0), 0) % colors.length];
  const style = `width:${size}px; height:${size}px;`;
  const fallback = `<div class="auth-ava" style="${style} background:${color};">${escapeHtml(initials)}</div>`;
  return m.avatar ? `<img class="auth-ava" style="${style}" src="${escapeHtml(m.avatar)}" onerror="if (this.parentNode) this.outerHTML=${escapeHtml(JSON.stringify(fallback))}">` : fallback;
}

function authMsgHTML() {
  const m = authState.msg;
  return m ? `<div class="auth-msg ${m.type}">${escapeHtml(m.text)}</div>` : '';
}

function renderAuth() {
  const el = document.getElementById('authScreen');
  const st = authState;
  const busy = st.busy ? 'disabled' : '';
  if (st.step === 'pick') {
    const list = st.members === null
      ? '<div class="auth-muted" style="padding:20px;">Loading…</div>'
      : st.members.map((m, i) => `<button class="who${st.selected && sameUser(st.selected.name, m.name) ? ' sel' : ''}" onclick="selectMember(${i})">${memberAvatar(m)}${escapeHtml(m.name)}</button>`).join('');
    el.innerHTML = `<div class="card" style="text-align:center;">
      <div style="font-size:44px;">🦄</div>
      <h2 style="margin:6px 0 4px;">Welcome to theGooldbook</h2>
      <div class="auth-muted" style="margin-bottom:16px;">Who are you?</div>
      ${authMsgHTML()}${list}
      <button class="btn auth-btn" style="margin-top:6px;" ${busy || (st.selected ? '' : 'disabled')} onclick="sendCode()">${st.busy ? 'Sending…' : 'Email me a code ✉️'}</button>
      <div style="border-top:1px solid #eee; margin:16px 0 10px;"></div>
      <div class="auth-muted">Not on the list?</div>
      <button class="btn btn-alt auth-btn" style="margin-top:8px;" onclick="showAuthScreen('join')">✋ Request to join</button>
    </div>`;
  } else if (st.step === 'code') {
    el.innerHTML = `<div class="card" style="text-align:center;">
      <div style="display:flex; justify-content:center; margin:6px 0 10px;">${memberAvatar(st.selected, 64)}</div>
      <h2 style="margin:0 0 6px;">Hi ${escapeHtml(st.selected.name)}!</h2>
      <div class="auth-muted">${st.textHint
        ? `We texted a 6-digit code to <b>${escapeHtml(st.textHint)}</b><br>and emailed it to <b>${escapeHtml(st.emailHint)}</b>`
        : `We emailed a 6-digit code to<br><b>${escapeHtml(st.emailHint)}</b>`}</div>
      <input id="codeInput" class="code-input" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="••••••" oninput="if(this.value.replace(/\\D/g,'').length===6) submitCode()">
      ${authMsgHTML()}
      <button class="btn auth-btn" style="background:#2ecc71;" ${busy} onclick="submitCode()">${st.busy ? 'Checking…' : 'Sign in'}</button>
      <div class="auth-muted" style="margin-top:10px;">The code works for 10 minutes. ${st.textHint ? 'Check your messages or email.' : "Check your junk folder if you don't see it."}</div>
      <button class="auth-link" ${busy} onclick="sendCode()">Resend code</button>
      <button class="auth-link quiet" onclick="showAuthScreen('pick')">Not you? Pick a different name</button>
    </div>`;
    setTimeout(() => { const i = document.getElementById('codeInput'); if (i && !st.busy) i.focus(); }, 50);
  } else if (st.step === 'join') {
    const j = st.join;
    el.innerHTML = `<div class="card">
      <h2 style="margin:0 0 4px; text-align:center;">Request to join ✋</h2>
      <div class="auth-muted" style="margin-bottom:14px;">theGooldbook is just for family. Your request will be checked before you can see anything.</div>
      <label class="auth-label" for="joinName">Your name (how it shows on posts)</label>
      <input id="joinName" maxlength="40" autocomplete="name" value="${escapeHtml(j.name || '')}">
      <label class="auth-label" for="joinEmail">Your email</label>
      <input id="joinEmail" type="email" maxlength="100" autocomplete="email" value="${escapeHtml(j.email || '')}">
      <label class="auth-label" for="joinPhone">Cell phone for texts (optional)</label>
      <input id="joinPhone" type="tel" maxlength="30" autocomplete="tel" placeholder="Include country code if outside the US" value="${escapeHtml(j.phone || '')}">
      <label class="auth-label" for="joinNote">Note (optional)</label>
      <textarea id="joinNote" rows="2" maxlength="300" placeholder="Who are you in the family?">${escapeHtml(j.note || '')}</textarea>
      ${authMsgHTML()}
      <button class="btn auth-btn" ${busy} onclick="submitJoin()">${st.busy ? 'Sending…' : 'Send request'}</button>
      <button class="auth-link quiet" onclick="showAuthScreen('pick')">← Back</button>
    </div>`;
  } else if (st.step === 'waiting') {
    const pj = JSON.parse(localStorage.getItem('gb_join') || '{}');
    el.innerHTML = `<div class="card" style="text-align:center; padding:28px 18px;">
      <div style="font-size:52px;">⏳</div>
      <h2 style="margin:8px 0 6px;">Request sent!</h2>
      <div class="auth-muted">Thanks, <b>${escapeHtml(pj.name || '')}</b>. Once you're approved you'll get an email at<br><b>${escapeHtml(pj.emailHint || 'your email')}</b>.</div>
      ${authMsgHTML()}
      <button class="btn auth-btn" style="margin-top:18px;" ${busy} onclick="checkJoinStatus()">${st.busy ? 'Checking…' : 'Check again'}</button>
      <button class="auth-link quiet" onclick="cancelJoinWait()">I already have an account</button>
    </div>`;
  }
}

function selectMember(i) {
  authState.selected = authState.members[i];
  authState.msg = null;
  renderAuth();
}

async function sendCode() {
  if (!authState.selected || authState.busy) return;
  authState.busy = true; authState.msg = null; renderAuth();
  try {
    const r = await apiPost({ action: 'requestCode', name: authState.selected.name });
    authState.busy = false;
    if (r.ok) {
      authState.emailHint = r.emailHint;
      authState.textHint = r.textHint || '';
      authState.step = 'code';
      authState.msg = { type: 'info', text: authState.textHint ? 'Code sent! Check your messages or email.' : 'Code sent! Check your email.' };
    } else {
      authState.msg = { type: 'error', text: r.message || "Couldn't send a code. Please try again." };
    }
  } catch (e) {
    authState.busy = false;
    authState.msg = { type: 'error', text: "Couldn't reach theGooldbook. Check your connection and try again." };
  }
  renderAuth();
}

async function submitCode() {
  const input = document.getElementById('codeInput');
  const code = (input ? input.value : '').replace(/\D/g, '');
  if (authState.busy) return;
  if (code.length !== 6) { authState.msg = { type: 'error', text: 'Enter the 6-digit code from the email.' }; renderAuth(); return; }
  authState.busy = true; authState.msg = null; renderAuth();
  try {
    const r = await apiPost({ action: 'verifyCode', name: authState.selected.name, code });
    authState.busy = false;
    if (r.ok) {
      authToken = r.token; currentMe = r.me;
      localStorage.setItem('gb_token', authToken);
      localStorage.setItem('gb_me', JSON.stringify(currentMe));
      localStorage.removeItem('gb_join');
      authState.msg = null;
      enterApp();
      return;
    }
    authState.msg = { type: 'error', text: r.message || "That code didn't work." };
  } catch (e) {
    authState.busy = false;
    authState.msg = { type: 'error', text: "Couldn't reach theGooldbook. Check your connection and try again." };
  }
  renderAuth();
}

async function submitJoin() {
  if (authState.busy) return;
  const j = authState.join = {
    name: document.getElementById('joinName').value.trim(),
    email: document.getElementById('joinEmail').value.trim(),
    phone: document.getElementById('joinPhone').value.trim(),
    note: document.getElementById('joinNote').value.trim()
  };
  if (j.name.length < 2) { authState.msg = { type: 'error', text: 'Please enter your name.' }; renderAuth(); return; }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(j.email)) { authState.msg = { type: 'error', text: 'Please enter a valid email address.' }; renderAuth(); return; }
  authState.busy = true; authState.msg = null; renderAuth();
  try {
    const r = await apiPost({ action: 'requestJoin', name: j.name, email: j.email, phone: j.phone, note: j.note, device: getDeviceId() });
    authState.busy = false;
    if (r.ok) {
      localStorage.setItem('gb_join', JSON.stringify({ id: r.id, name: r.name, emailHint: r.emailHint }));
      authState.join = {};
      showAuthScreen('waiting');
      return;
    }
    authState.msg = { type: 'error', text: r.message || "Couldn't send your request. Please try again." };
  } catch (e) {
    authState.busy = false;
    authState.msg = { type: 'error', text: "Couldn't reach theGooldbook. Check your connection and try again." };
  }
  renderAuth();
}

async function checkJoinStatus() {
  const pj = JSON.parse(localStorage.getItem('gb_join') || 'null');
  if (!pj || authState.busy) return;
  authState.busy = true; authState.msg = null; renderAuth();
  try {
    const r = await apiPost({ action: 'joinStatus', id: pj.id });
    authState.busy = false;
    if (r.status === 'approved') {
      localStorage.removeItem('gb_join');
      authState.members = null;
      authState.selected = { name: pj.name, avatar: '' };
      showAuthScreen('pick', { type: 'info', text: `You're approved, ${pj.name}! Tap "Email me a code" to sign in.` });
      return;
    }
    if (r.status === 'declined' || r.status === 'missing') {
      localStorage.removeItem('gb_join');
      showAuthScreen('pick', { type: 'error', text: "Your request wasn't approved." });
      return;
    }
    authState.msg = { type: 'info', text: 'Still waiting. Try again a bit later.' };
  } catch (e) {
    authState.busy = false;
    authState.msg = { type: 'error', text: "Couldn't reach theGooldbook. Check your connection and try again." };
  }
  renderAuth();
}

function cancelJoinWait() {
  localStorage.removeItem('gb_join');
  showAuthScreen('pick');
}

// ---- Join requests (admin) ----

function renderJoinRequests() {
  const el = document.getElementById('joinRequests');
  if (!currentMe || currentMe.role !== 'admin' || !joinRequests.length || filterVal) { el.innerHTML = ''; return; }
  el.innerHTML = `<div class="card join-card"><b>✋ ${joinRequests.length} ${joinRequests.length === 1 ? 'request' : 'requests'} to join</b>${joinRequests.map(r => `
    <div class="join-req">${memberAvatar({ name: r.name, avatar: '' })}<div style="flex:1; min-width:0;"><b style="color:var(--gb-blue)">${escapeHtml(r.name)}</b><div class="auth-muted" style="text-align:left; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(r.email)}${r.phone ? ` · 📱 ${escapeHtml(r.phone)}` : ''} · ${timeAgo(r.time) || 'just now'}</div></div></div>
    ${r.note ? `<div class="join-note">"${escapeHtml(r.note)}"</div>` : '<div style="height:10px;"></div>'}
    <div style="display:flex; gap:8px;">
      <button class="btn" style="flex:1; background:#2ecc71;" onclick="decideJoinRequest(${jsArg(r.id)}, true, this)">✓ Approve</button>
      <button class="btn btn-alt" style="flex:1;" onclick="decideJoinRequest(${jsArg(r.id)}, false, this)">Decline</button>
    </div>`).join('<hr style="border:0; border-top:1px solid #f0e2a0; margin:14px 0 0;">')}</div>`;
}

async function decideJoinRequest(id, approve, btn) {
  if (!approve && !confirm('Decline this request?')) return;
  btn.disabled = true; btn.textContent = approve ? 'Approving…' : 'Declining…';
  try {
    const r = await apiPost({ action: approve ? 'approveRequest' : 'declineRequest', id });
    if (r.ok) {
      joinRequests = joinRequests.filter(x => x.id !== id);
      renderJoinRequests();
      showNotif(approve ? `${r.name} is in! They've been emailed how to sign in.` : `Declined ${r.name}'s request.`);
      return;
    }
    alert(r.message || 'Something went wrong. Please try again.');
  } catch (e) {
    alert("Couldn't reach theGooldbook. Please try again.");
  }
  renderJoinRequests();
}

// ---- Text notification settings (profile) ----

const NOTIFY_OPTIONS = [
  ['newPosts', 'Someone posts something new'],
  ['comments', 'Someone comments on my post'],
  ['reactions', 'Someone reacts to my post'],
  ['mentions', 'Someone @mentions me']
];

let settingsOpen = false;     // keeps the section open across re-renders
let emailChangeHint = '';     // set while waiting for the code sent to a new email

function notifySummary() {
  if (!currentMe || currentMe.notifyMode !== 'text' || !currentMe.notify) return '';
  const on = NOTIFY_OPTIONS.filter(([key]) => currentMe.notify[key]).length;
  return ` · ${on} of ${NOTIFY_OPTIONS.length} texts on`;
}

// Collapsed "Notifications & contact" box on your own profile
function settingsHTML() {
  if (!currentMe) return '';
  const textMode = currentMe.notifyMode === 'text' && currentMe.notify;
  const hasEmail = typeof currentMe.email === 'string';
  if (!textMode && !hasEmail) return '';
  const toggles = textMode ? `<div class="settings-group"><b>📱 Text me when…</b>
      ${NOTIFY_OPTIONS.map(([key, label]) => `<label class="notify-row"><input type="checkbox" ${currentMe.notify[key] ? 'checked' : ''} onchange="setNotifyPref('${key}', this)"><span>${label}</span></label>`).join('')}
    </div>` : '';
  const textTo = textMode && hasEmail ? `<div class="settings-group">
      <label class="auth-label" for="textToInput">📱 Texts go to</label>
      <div class="settings-row"><input id="textToInput" maxlength="100" autocomplete="tel" value="${escapeHtml(currentMe.textToRaw || '')}" placeholder="${escapeHtml(currentMe.email)}"><button class="btn" onclick="saveTextTo(this)">Save</button></div>
      <div class="settings-hint">A cell number (with country code if outside the US) or an iMessage email. Leave blank to use your sign-in email.</div>
    </div>` : '';
  const email = !hasEmail ? '' : emailChangeHint ? `<div class="settings-group">
      <label class="auth-label" for="emailCodeInput">✉️ Confirm your new email</label>
      <div class="settings-hint" style="margin-bottom:6px;">We emailed a 6-digit code to <b>${escapeHtml(emailChangeHint)}</b>. Your email changes once you enter it.</div>
      <div class="settings-row"><input id="emailCodeInput" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="••••••"><button class="btn" onclick="confirmEmailChange(this)">Confirm</button></div>
      <button class="auth-link quiet" style="margin:6px 0 0;" onclick="emailChangeHint=''; render();">Cancel</button>
    </div>` : `<div class="settings-group">
      <label class="auth-label" for="emailInput">✉️ Sign-in email</label>
      <div class="settings-row"><input id="emailInput" type="email" maxlength="100" autocomplete="email" value="${escapeHtml(currentMe.email)}"><button class="btn" onclick="startEmailChange(this)">Change</button></div>
      <div class="settings-hint">Where your sign-in codes are emailed. We'll send a code to the new address to confirm it.</div>
    </div>`;
  const where = textMode ? `<div class="settings-hint">Texts currently go to <b>${escapeHtml(currentMe.textTo || '')}</b>.</div>` : '';
  return `<hr style="border:0; border-top:1px solid #eee; margin:15px 0;">
    <details class="settings-box" ${settingsOpen ? 'open' : ''} ontoggle="settingsOpen = this.open">
      <summary>⚙️ Notifications &amp; contact<span class="settings-note">${notifySummary()}</span></summary>
      <div style="text-align:left;">${toggles}${textTo}${email}${where}</div>
    </details>`;
}

function saveMe() {
  localStorage.setItem('gb_me', JSON.stringify(currentMe));
}

async function saveTextTo(btn) {
  const value = document.getElementById('textToInput').value.trim();
  btn.disabled = true;
  try {
    const r = await apiPost({ action: 'setTextTo', textTo: value });
    if (!r.ok) { alert(r.message || "That didn't save — please try again."); return; }
    currentMe.textToRaw = r.textToRaw; currentMe.textTo = r.textTo; saveMe();
    showNotif(r.textToRaw ? `Texts will go to ${r.textTo}.` : 'Texts will go to your sign-in email.');
    render();
  } catch (e) { alert("Couldn't reach theGooldbook. Please try again."); }
  finally { btn.disabled = false; }
}

async function startEmailChange(btn) {
  const value = document.getElementById('emailInput').value.trim();
  if (value.toLowerCase() === String(currentMe.email).toLowerCase()) return;
  btn.disabled = true;
  try {
    const r = await apiPost({ action: 'requestEmailChange', email: value });
    if (!r.ok) { alert(r.message || "Couldn't send a code — please try again."); return; }
    emailChangeHint = r.emailHint;
    render();
  } catch (e) { alert("Couldn't reach theGooldbook. Please try again."); }
  finally { btn.disabled = false; }
}

async function confirmEmailChange(btn) {
  const code = document.getElementById('emailCodeInput').value.replace(/\D/g, '');
  if (code.length !== 6) return alert('Enter the 6-digit code from the email.');
  btn.disabled = true;
  try {
    const r = await apiPost({ action: 'confirmEmailChange', code });
    if (!r.ok) {
      alert(r.message || "That didn't work — please try again.");
      if (r.error === 'expired') { emailChangeHint = ''; render(); }
      return;
    }
    emailChangeHint = '';
    currentMe.email = r.email; currentMe.textTo = r.textTo; saveMe();
    showNotif('Your sign-in email was changed.');
    render();
  } catch (e) { alert("Couldn't reach theGooldbook. Please try again."); }
  finally { btn.disabled = false; }
}

async function setNotifyPref(key, box) {
  const wanted = box.checked;
  box.disabled = true;
  try {
    const r = await apiPost({ action: 'setNotify', notify: { [key]: wanted } });
    if (!r.ok) throw new Error(r.error || 'failed');
    currentMe.notify = r.notify || { ...currentMe.notify, [key]: wanted };
    saveMe();
    const note = document.querySelector('.settings-note');
    if (note) note.textContent = notifySummary();
    showNotif(wanted ? 'Turned on.' : 'Turned off.');
  } catch (e) {
    box.checked = !wanted;
    showNotif("That didn't save — please try again.");
  }
  box.disabled = false;
}
