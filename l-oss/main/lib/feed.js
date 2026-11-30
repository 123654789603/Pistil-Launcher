'use strict';
/* 启动器元数据：主页服务器、好友房间、公告、更新检查 */
const net = require('./net');
const store = require('./store');
const util = require('./util');

/** 内置全球服务器（首页/联机页的「全球服务器」默认数据，按规模从大到小排列） */
const BUILTIN_SERVERS = [
  { name: 'Hypixel', address: 'mc.hypixel.net', edition: 'java', region: '全球', size: '超大型', note: '全球最大小游戏', icon: 'H', tags: ['小游戏', '超大型'] },
  { name: 'DonutSMP', address: 'donutsmp.net', edition: 'java', region: '全球', size: '超大型', note: '超大型生存 / Lifesteal', icon: 'D', tags: ['生存', '超大型'] },
  { name: 'Hive 基岩', address: 'geo.hivebedrock.network', edition: 'bedrock', region: '全球', size: '超大型', note: '基岩版小游戏', icon: 'H', tags: ['基岩', '小游戏', '超大型'] },
  { name: 'CubeCraft 基岩', address: 'mco.cubecraft.net', edition: 'bedrock', region: '全球', size: '超大型', note: '基岩版小游戏', icon: 'C', tags: ['基岩', '小游戏', '超大型'] },
  { name: 'Lifeboat', address: 'play.lbsg.net', edition: 'bedrock', region: '全球', size: '大型', note: '基岩版小游戏', icon: 'L', tags: ['基岩', '小游戏'] },
  { name: 'Minehut', address: 'minehut.com', edition: 'java', region: '全球', size: '大型', note: '免费开服 / 小游戏', icon: 'M', tags: ['免费服', '小游戏'] },
  { name: 'PikaNetwork', address: 'play.pika-network.net', edition: 'java', region: '全球', size: '大型', note: '小游戏 / 天空岛', icon: 'P', tags: ['小游戏', '空岛'] },
  { name: 'MCPvP', address: 'play.mcpvp.com', edition: 'java', region: '全球', size: '大型', note: 'PvP / 小游戏', icon: 'V', tags: ['PvP', '小游戏'] },
  { name: 'Wynncraft', address: 'play.wynncraft.com', edition: 'java', region: '全球', size: '大型', note: 'MMORPG 大型世界', icon: 'W', tags: ['RPG', '大型'] },
  { name: 'CubeCraft', address: 'play.cubecraft.net', edition: 'java', region: '全球', size: '大型', note: '小游戏合集', icon: 'C', tags: ['小游戏', '大型'] },
  { name: 'GommeHD', address: 'gommehd.net', edition: 'java', region: '欧洲', size: '大型', note: '德服小游戏', icon: 'G', tags: ['欧洲', '小游戏'] },
  { name: 'ManaCube', address: 'play.manacube.com', edition: 'java', region: '全球', size: '大型', note: '生存 / 空岛 / 跑酷', icon: 'M', tags: ['生存', '空岛'] },
  { name: '2B2T', address: '2b2t.org', edition: 'java', region: '全球', size: '大型', note: '无政府生存', icon: '2', tags: ['无政府', '生存'] },
  { name: 'MCCentral', address: 'play.mccentral.org', edition: 'java', region: '全球', size: '大型', note: '综合生存', icon: 'N', tags: ['生存', '综合'] },
  { name: 'JartexNetwork', address: 'play.jartexnetwork.com', edition: 'java', region: '全球', size: '中型', note: '小游戏 / 生存', icon: 'J', tags: ['小游戏', '生存'] },
  { name: 'Rinaorc', address: 'play.rinaorc.com', edition: 'java', region: '欧洲', size: '中型', note: '法服小游戏', icon: 'R', tags: ['欧洲', '小游戏'] },
  { name: 'Purple Prison', address: 'purpleprison.net', edition: 'java', region: '全球', size: '中型', note: '监狱 / PvP', icon: 'P', tags: ['监狱', 'PvP'] },
  { name: 'PvP Legacy', address: 'play.pvplegacy.net', edition: 'java', region: '全球', size: '中型', note: '纯 PvP', icon: 'P', tags: ['PvP', '中型'] },
  { name: 'LemonCloud', address: 'play.lemoncloud.net', edition: 'java', region: '欧洲', size: '中型', note: '法服小游戏', icon: 'L', tags: ['欧洲', '小游戏'] },
  { name: 'MineSuperior', address: 'play.minesuperior.com', edition: 'java', region: '全球', size: '中型', note: '空岛 / 生存', icon: 'S', tags: ['空岛', '生存'] },
  { name: 'Skyblock.net', address: 'play.skyblock.net', edition: 'java', region: '全球', size: '中型', note: '老牌空岛', icon: 'S', tags: ['空岛', '中型'] },
  { name: 'Lifesteal', address: 'play.lifesteal.rip', edition: 'java', region: '全球', size: '小型', note: 'Lifesteal 生存', icon: 'L', tags: ['生存', '小型'] },
  { name: 'Origin Realms', address: 'play.originrealms.com', edition: 'java', region: '全球', size: '小型', note: '自定义模型 / RPG', icon: 'O', tags: ['RPG', '小型'] },
  { name: '9b9t', address: '9b9t.com', edition: 'java', region: '全球', size: '小型', note: '无政府生存', icon: '9', tags: ['无政府', '小型'] },
  { name: 'Constantiam', address: 'constantiam.net', edition: 'java', region: '全球', size: '小型', note: '无政府生存', icon: 'C', tags: ['无政府', '小型'] },
  { name: 'Advancius', address: 'mc.advancius.net', edition: 'java', region: '欧洲', size: '小型', note: '生存 / 基岩支持', icon: 'A', tags: ['欧洲', '生存'] },
  { name: 'RetroMC', address: 'mc.retromc.org', edition: 'java', region: '全球', size: '小型', note: 'Beta 1.7.3 复古服', icon: 'R', tags: ['复古', '小型'] },
  { name: 'Galaxite', address: 'play.galaxite.net', edition: 'bedrock', region: '全球', size: '中型', note: '基岩版小游戏', icon: 'G', tags: ['基岩', '小游戏'] }
];

const NEWS = [
  {
    id: 'n1',
    title: '1.21.4 / 26.3 版本已可一键安装',
    body: '「下载 → 游戏本体」支持全部正式版与快照，自动匹配 Java 运行时，国内镜像加速。',
    tag: '更新',
    date: '2026-11-20'
  },
  {
    id: 'n2',
    title: '红石联机：房间永久保留',
    body: '房主下线后房间仍然留在朋友列表里，重新上线即可继续直连；支持一键复制地址与自动进服。',
    tag: '联机',
    date: '2026-11-18'
  },
  {
    id: 'n3',
    title: '壁纸与个性化',
    body: '设置 → 个性化：内置 79 张我的世界风格壁纸（含网络精选 1080P），支持导入本地图片、调节模糊/暗度/主色与启动动画。',
    tag: '外观',
    date: '2026-11-15'
  }
];

async function fetchPublicServers() {
  const cfg = store.get();
  const custom = (cfg.servers || []).map((s) => ({ ...s, custom: true }));
  // 自定义在前，内置在后；同地址只留一条，避免玩家自己加过又出现重复
  const map = new Map();
  for (const s of [...custom, ...BUILTIN_SERVERS]) {
    const key = String(s.address || '').toLowerCase();
    if (!key || map.has(key)) continue;
    map.set(key, s);
  }
  return { servers: [...map.values()] };
}

async function checkLauncherUpdate() {
  // 预留的更新检查：读取远端 version.json，失败时静默
  try {
    const data = await net.getJson('https://example.invalid/obsidian-launcher/latest.json', { source: 'official', timeout: 4000, retries: 0 });
    return { ok: true, latest: data.version, notes: data.notes || '' };
  } catch (_) {
    return { ok: false, latest: '1.0.0', notes: '已是最新版本（本地版本 1.0.0）' };
  }
}

module.exports = { BUILTIN_SERVERS, NEWS, fetchPublicServers, checkLauncherUpdate };
