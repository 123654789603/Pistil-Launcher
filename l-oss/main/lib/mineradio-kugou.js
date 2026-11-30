'use strict';
/* 采用 Mineradio 的酷狗接口（kugou-api.js 的搜索/歌词方案，简化为直连），供音乐台使用 */
const fs = require('fs');
const https = require('https');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

function reqJson(url, headers = {}, timeout = 15000) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { return reject(e); }
    const r = https.request({
      hostname: u.hostname, path: u.pathname + u.search, method: 'GET', timeout,
      headers: Object.assign({
        'user-agent': UA,
        referer: 'https://www.kugou.com/',
        accept: 'application/json, text/plain, */*'
      }, headers)
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return reqJson(new URL(res.headers.location, url).toString(), headers, timeout).then(resolve, reject);
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch (e) { reject(e); }
      });
    });
    r.on('error', reject);
    r.on('timeout', () => { r.destroy(); reject(new Error('timeout')); });
    r.end();
  });
}

function normKey(s) {
  return String(s || '').toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\b(feat|ft|featuring|remix|edit|version|official|live|remaster(ed)?)\b/g, ' ')
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

async function search(keywords, limit) {
  const lim = Math.max(1, Math.min(Number(limit) || 20, 30));
  const url = 'https://songsearch.kugou.com/song_search_v2?keyword=' + encodeURIComponent(keywords) +
    '&page=1&pagesize=' + lim + '&platform=WebFilter&userid=-1&clientver=2000&iscorrection=1&privilege_filter=0';
  const j = await reqJson(url);
  const lists = (j && j.data && j.data.lists) || [];
  const seen = new Set();
  const out = [];
  for (const it of lists) {
    if (!it || !it.FileHash) continue;
    const name = String(it.SongName || it.FileName || '').replace(/<[^>]+>/g, '').trim();
    const artist = String(it.SingerName || '').trim();
    const key = normKey(name) + '|' + normKey(artist);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: 'kugou:' + it.FileHash,
      source: 'kugou',
      rawsrc: it.FileHash,
      albumId: it.AlbumID || '',
      albumAudioId: it.MixSongID || it.AlbumAudioID || '',
      name,
      artist,
      album: String(it.AlbumName || '').trim(),
      genre: '酷狗音乐',
      duration: Number(it.Duration) || 0,
      artwork: it.Image ? String(it.Image) : '',
      online: true
    });
  }
  return out;
}

async function songUrl(params) {
  const hash = String(params.hash || '');
  const albumId = String(params.albumId || '');
  if (!hash) throw new Error('缺少 hash');
  const mid = 'obsidian' + Date.now();
  const cookie = 'kg_mid=' + mid + '; kg_dfid=0';
  const urls = [
    'https://wwwapi.kugou.com/yy/index.php?r=play/getdata&hash=' + encodeURIComponent(hash) +
      '&album_id=' + encodeURIComponent(albumId) + '&dfid=0&mid=' + mid + '&appid=1014&platid=4',
    'https://m.kugou.com/app/i/getSongInfo.php?cmd=playInfo&hash=' + encodeURIComponent(hash) +
      '&album_id=' + encodeURIComponent(albumId)
  ];
  for (const u of urls) {
    try {
      const j = await reqJson(u, { cookie });
      const d = (j && (j.data || j)) || {};
      const url = d.play_url || d.url || d.playUrl || '';
      if (url) return { url: String(url), provider: 'kugou' };
    } catch (_) { /* next */ }
  }
  return { url: '', provider: 'kugou' };
}

async function lyric(hash, duration, keyword) {
  const u = 'https://krcs.kugou.com/search?ver=1&man=yes&client=pc&keyword=' + encodeURIComponent(keyword || '') +
    '&duration=' + Math.max(0, Number(duration) || 0) * 1000 + '&hash=' + encodeURIComponent(hash || '');
  const j = await reqJson(u);
  const cand = (j && Array.isArray(j.candidates) && j.candidates[0]) || null;
  if (!cand || !cand.id) return '';
  const d = await reqJson('https://krcs.kugou.com/download?ver=1&client=pc&id=' + encodeURIComponent(cand.id) +
    '&accesskey=' + encodeURIComponent(cand.accesskey || '') + '&fmt=lrc&charset=utf8');
  const raw = (d && d.content) || '';
  if (!raw) return '';
  try { return Buffer.from(raw, 'base64').toString('utf8'); } catch (_) { return ''; }
}

module.exports = { search, songUrl, lyric, normKey };
