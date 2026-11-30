'use strict';
/* AI 造 Mod：把一句描述变成可构建的 Forge 1.20.1 模组工程
 * - DeepSeek/OpenAI 兼容模型只负责「设计 JSON」，本地负责生成 Java、贴图、模型、配方和用法
 * - 纹理是本地逐像素绘制的 PNG，不依赖 canvas / 第三方图形库
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { spawn } = require('child_process');
const paths = require('./paths');
const llm = require('./llm');
const assistant = require('./assistant');

const MC_VERSION = '1.20.1';
const FORGE_VERSION = '47.4.28';
const PACK_FORMAT = 15;

/* ---------------- 通用 ---------------- */
function clampText(s, n) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n); }
function safeId(s, fallback) {
  let v = String(s || '').toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^_+|_+$/g, '');
  if (!/^[a-z]/.test(v)) v = 'pistil_' + v;
  v = v.slice(0, 32);
  return v || fallback;
}
function hexColor(s, fallback) {
  const m = String(s || '').match(/^#?([0-9a-f]{6})$/i);
  return m ? '#' + m[1].toLowerCase() : fallback;
}
function rgb(hex) {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
function blend(a, b, t) { return a.map((v, i) => Math.round(v + (b[i] - v) * t)); }
function javaStr(s) { return JSON.stringify(String(s == null ? '' : s)); }

/* ---------------- PNG（RGBA） ---------------- */
let CRC_TABLE = null;
function crc32(buf) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const body = Buffer.concat([typeBuf, data]);
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), 8 + data.length);
  return out;
}
function makePng(w, h, pixels) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    pixels.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}
function pixelCanvas(w, h, paint) {
  const px = Buffer.alloc(w * h * 4);
  const set = (x, y, c, a = 255) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const i = (y * w + x) * 4;
    px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; px[i + 3] = a;
  };
  paint(set, w, h);
  return makePng(w, h, px);
}
function paintSword(spec) {
  const primary = rgb(spec.primary);
  const secondary = rgb(spec.secondary);
  const glow = rgb(spec.glow);
  const handle = [86, 57, 31];
  return pixelCanvas(16, 16, (set) => {
    // 刀身：左下到右上的斜线
    for (let i = 0; i < 11; i++) {
      const x = 3 + i, y = 12 - i;
      set(x, y, blend(primary, [255, 255, 255], 0.1));
      set(x + 1, y, blend(primary, secondary, 0.35));
      if (i % 3 === 0) set(x, y - 1, glow, 235);
      if (i % 4 === 1) set(x + 1, y + 1, glow, 150);
    }
    set(12, 2, glow);
    set(13, 2, [255, 255, 255], 220);
    // 护手
    for (let x = 2; x <= 6; x++) set(x, 12, secondary);
    set(3, 13, secondary); set(4, 13, secondary);
    // 握柄
    for (let i = 0; i < 3; i++) { set(4 + i, 13 + i, handle); set(3 + i, 13 + i, blend(handle, [0, 0, 0], 0.28)); }
    // 高光
    set(6, 8, [255, 255, 255], 210);
    set(8, 6, [255, 255, 255], 210);
  });
}
function paintGem(spec) {
  const primary = rgb(spec.primary), secondary = rgb(spec.secondary), glow = rgb(spec.glow);
  return pixelCanvas(16, 16, (set) => {
    const pts = [[8, 1], [12, 5], [12, 10], [8, 14], [4, 10], [4, 5]];
    for (let y = 1; y <= 14; y++) {
      for (let x = 1; x <= 14; x++) {
        const dx = Math.abs(x - 8), dy = Math.abs(y - 7.5);
        if (dx + dy * 0.75 < 5.2) {
          const edge = dx + dy * 0.75 > 4.1;
          set(x, y, edge ? secondary : blend(primary, glow, (x + y) / 30), edge ? 235 : 255);
        }
      }
    }
    set(6, 5, [255, 255, 255], 240);
    set(7, 4, [255, 255, 255], 190);
    set(9, 10, glow, 220);
    for (const p of pts) set(p[0], p[1], glow, 160);
  });
}
function paintBlock(spec) {
  const primary = rgb(spec.primary), secondary = rgb(spec.secondary), glow = rgb(spec.glow);
  return pixelCanvas(16, 16, (set) => {
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const border = x === 0 || y === 0 || x === 15 || y === 15;
        const vein = (x * 7 + y * 11) % 13 === 0 || (x + y * 3) % 17 === 0;
        set(x, y, border ? blend(secondary, [0, 0, 0], 0.35) : (vein ? glow : blend(primary, secondary, 0.25 + ((x * 3 + y) % 5) / 12)), border ? 255 : 245);
      }
    }
    for (let i = 0; i < 5; i++) set(3 + i * 2, 7 + (i % 2), [255, 255, 255], 210);
    set(4, 4, glow); set(11, 4, glow); set(4, 11, glow); set(11, 11, glow);
  });
}

/* ---------------- 规划 ---------------- */
function fallbackSpec(description) {
  const d = String(description || '');
  const lower = d.toLowerCase();
  const isWeapon = /剑|刀|武器|sword|blade|weapon|长枪|斧/.test(d) || /sword|weapon/.test(lower);
  const isBlock = /方块|灯|台|炉|宝箱|block|lamp|beacon/.test(d) || /block|lamp/.test(lower);
  const isFood = /食物|料理|food|药水|饮品|茶/.test(d) || /food/.test(lower);
  let theme = { primary: '#f3d49a', secondary: '#8b5a2b', glow: '#fff3c4' };
  if (/冰|雪|霜|ice|frost/.test(d)) theme = { primary: '#8fe9ff', secondary: '#2e6fa8', glow: '#e8ffff' };
  else if (/火|焰|炎|fire|flame/.test(d)) theme = { primary: '#ff9a5c', secondary: '#9b341d', glow: '#fff0a8' };
  else if (/雷|电|thunder|lightning/.test(d)) theme = { primary: '#c9a8ff', secondary: '#5d3aa6', glow: '#f2e6ff' };
  else if (/自然|木|forest|nature|草/.test(d)) theme = { primary: '#96e38a', secondary: '#3d7c3a', glow: '#e7ffd6' };
  else if (/血|暗|黑|shadow|dark/.test(d)) theme = { primary: '#d26bbd', secondary: '#571f4f', glow: '#ffd7f4' };

  const itemId = safeId((isWeapon ? 'ai_glow_blade' : isFood ? 'ai_star_food' : 'ai_star_gem'), 'ai_star_gem');
  const itemName = isWeapon ? '花蕊·辉光之刃' : (isFood ? '花蕊·星屑料理' : '花蕊·星辉结晶');
  const items = [{
    id: itemId, name: itemName, kind: isWeapon ? 'sword' : 'item',
    material: 'minecraft:amethyst_shard', attack: 8, speed: -2.2, rarity: 'rare',
    lore: clampText(description, 80) || '由 Pistil Launcher 的 AI 造物工坊生成。'
  }];
  const blocks = isBlock ? [{
    id: 'ai_glow_lamp', name: '花蕊·辉光灯', light: 15, hardness: 2.2,
    material: 'minecraft:iron_ingot', lore: '在黑暗里也会发亮。'
  }] : [];
  return {
    modId: safeId((isWeapon ? 'glow_blade' : isBlock ? 'glow_lamp' : 'ai_artifacts') + '_' + Math.random().toString(36).slice(2, 5), 'ai_artifacts'),
    name: isWeapon ? '花蕊辉光武具' : isBlock ? '花蕊辉光灯' : '花蕊星辉造物',
    summary: clampText(description, 240) || '由 Pistil Launcher AI 造物工坊生成的 Minecraft Forge 模组。',
    theme, items, blocks, source: 'local'
  };
}

function normalizeSpec(raw, description) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const fallback = fallbackSpec(description);
  const spec = {
    modId: safeId(src.modId, fallback.modId),
    name: clampText(src.name, 40) || fallback.name,
    summary: clampText(src.summary || description, 300) || fallback.summary,
    theme: {
      primary: hexColor(src.theme && src.theme.primary, fallback.theme.primary),
      secondary: hexColor(src.theme && src.theme.secondary, fallback.theme.secondary),
      glow: hexColor(src.theme && src.theme.glow, fallback.theme.glow)
    },
    items: [],
    blocks: [],
    source: src.ai ? 'ai' : (src.source || 'local')
  };
  const rarityOk = new Set(['common', 'uncommon', 'rare', 'epic']);
  for (const it of (Array.isArray(src.items) ? src.items : []).slice(0, 3)) {
    const id = safeId(it && it.id, '');
    if (!id) continue;
    spec.items.push({
      id,
      name: clampText(it.name, 40) || id,
      kind: ['sword', 'pickaxe', 'axe', 'shovel', 'item'].includes(it.kind) ? it.kind : 'item',
      material: /^[a-z0-9_]+:[a-z0-9_/]+$/.test(String(it.material || '')) ? it.material : 'minecraft:amethyst_shard',
      attack: Math.max(1, Math.min(30, Number(it.attack) || 7)),
      speed: Math.max(-4, Math.min(0, Number(it.speed) || -2.2)),
      rarity: rarityOk.has(it.rarity) ? it.rarity : 'rare',
      lore: clampText(it.lore, 100)
    });
  }
  for (const b of (Array.isArray(src.blocks) ? src.blocks : []).slice(0, 2)) {
    const id = safeId(b && b.id, '');
    if (!id) continue;
    spec.blocks.push({
      id,
      name: clampText(b.name, 40) || id,
      light: Math.max(0, Math.min(15, Number(b.light) || 15)),
      hardness: Math.max(0.2, Math.min(20, Number(b.hardness) || 2)),
      material: /^[a-z0-9_]+:[a-z0-9_/]+$/.test(String(b.material || '')) ? b.material : 'minecraft:iron_ingot',
      lore: clampText(b.lore, 100)
    });
  }
  if (!spec.items.length && !spec.blocks.length) {
    spec.items = fallback.items;
    spec.blocks = fallback.blocks;
  }
  return spec;
}

async function planWithAI(description, model) {
  const opts = assistant.modelOptions(model || '');
  const prompt = [
    '你是 Minecraft 1.20.1 Forge 模组设计师。根据玩家描述，设计一个内容紧凑、可实现的小模组。',
    '只输出一个 JSON 对象，不要 markdown、不要解释。结构必须为：',
    '{"modId":"小写英文ID","name":"中文模组名","summary":"一句话介绍","theme":{"primary":"#rrggbb","secondary":"#rrggbb","glow":"#rrggbb"},"items":[{"id":"小写ID","name":"中文名","kind":"sword|pickaxe|axe|shovel|item","material":"minecraft:amethyst_shard","attack":8,"speed":-2.2,"rarity":"common|uncommon|rare|epic","lore":"一句描述"}],"blocks":[{"id":"小写ID","name":"中文名","light":15,"hardness":2.2,"material":"minecraft:iron_ingot","lore":"一句描述"}]}',
    '要求：items 至少 1 个、最多 3 个；blocks 0~2 个；模组名、物品名用中文；颜色符合描述氛围；不要生成 Java 代码。',
    '玩家描述：' + clampText(description, 700)
  ].join('\n');
  const res = await llm.chat({
    ...opts,
    model: opts.model,
    messages: [{ role: 'user', content: prompt }],
    temperature: 0.55,
    maxTokens: 1200,
    timeout: 60000
  });
  const text = String(res.content || '').trim();
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('模型没有返回 JSON');
  const obj = JSON.parse(m[0]);
  obj.ai = true;
  return normalizeSpec(obj, description);
}

/* ---------------- 工程文件 ---------------- */
function buildProject(spec) {
  const files = {};
  const add = (rel, content) => { files[rel.replace(/\\/g, '/')] = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8'); };
  const modId = spec.modId;
  const pkg = 'com.pistil.ai.' + modId;
  const base = 'src/main/java/' + pkg.replace(/\./g, '/');
  const itemEntries = spec.items;
  const blockEntries = spec.blocks;
  const firstItem = itemEntries[0];

  const itemRegs = itemEntries.map((it) => '    public static final RegistryObject<Item> ' + it.id.toUpperCase() + ' = ITEMS.register(' + javaStr(it.id) + ', () -> ' + itemCtor(it) + ');').join('\n');
  const blockRegs = blockEntries.map((b) => '    public static final RegistryObject<Block> ' + b.id.toUpperCase() + ' = BLOCKS.register(' + javaStr(b.id) + ', () -> new Block(BlockBehaviour.Properties.of().strength(' + b.hardness + 'f).lightLevel(state -> ' + b.light + ')));').join('\n');
  const blockItemRegs = blockEntries.map((b) => '    public static final RegistryObject<Item> ' + b.id.toUpperCase() + '_ITEM = ITEMS.register(' + javaStr(b.id) + ', () -> new BlockItem(ModBlocks.' + b.id.toUpperCase() + '.get(), new Item.Properties()));').join('\n');
  const creativeAdds = [
    ...itemEntries.map((it) => '            output.accept(ModItems.' + it.id.toUpperCase() + '.get());'),
    ...blockEntries.map((b) => '            output.accept(ModItems.' + b.id.toUpperCase() + '_ITEM.get());')
  ].join('\n');
  const firstStack = firstItem ? 'ModItems.' + firstItem.id.toUpperCase() + '.get()' : (blockEntries[0] ? 'ModItems.' + blockEntries[0].id.toUpperCase() + '_ITEM.get()' : 'Items.STONE');

  add('build.gradle', `plugins {
    id 'eclipse'
    id 'idea'
    id 'maven-publish'
    id 'net.minecraftforge.gradle' version '[6.0,6.2)'
}

version = '1.0.0'
group = 'com.pistil.ai'
base { archivesName = '${modId}' }

java.toolchain.languageVersion = JavaLanguageVersion.of(17)

minecraft {
    mappings channel: 'official', version: '${MC_VERSION}'
    runs {
        client { workingDirectory project.file('run'); property 'forge.logging.markers', 'REGISTRIES'; property 'forge.logging.console.level', 'debug'; mods { ${modId} { source sourceSets.main } } }
        server { workingDirectory project.file('run'); property 'forge.logging.markers', 'REGISTRIES'; property 'forge.logging.console.level', 'debug'; jvmArgs '-Xmx1G'; mods { ${modId} { source sourceSets.main } } }
    }
}

repositories { mavenCentral() }

dependencies { minecraft 'net.minecraftforge:forge:${MC_VERSION}-${FORGE_VERSION}' }

jar { manifest { attributes([
    'Specification-Title': '${modId}',
    'Specification-Vendor': 'Pistil AI',
    'Specification-Version': '1',
    'Implementation-Title': project.name,
    'Implementation-Version': project.jar.archiveVersion,
    'Implementation-Vendor': 'Pistil AI'
]) } }
`);
  add('settings.gradle', `pluginManagement {
    repositories {
        gradlePluginPortal()
        maven { name = 'MinecraftForge'; url = 'https://maven.minecraftforge.net/' }
    }
}
`);
  add('gradle.properties', `org.gradle.jvmargs=-Xmx1G
org.gradle.daemon=false
`);
  add('.gitignore', '.gradle/\nbuild/\nrun/\n*.iml\n.idea/\n');
  // 附带 Gradle Wrapper，生成后可直接构建
  try {
    const tpl = path.join(__dirname, '..', 'templates', 'gradle');
    for (const rel of ['gradlew', 'gradlew.bat', 'gradle/wrapper/gradle-wrapper.jar', 'gradle/wrapper/gradle-wrapper.properties']) {
      const src = path.join(tpl, rel.replace(/\//g, path.sep));
      if (fs.existsSync(src)) add(rel, fs.readFileSync(src));
    }
  } catch (_) { /* wrapper optional */ }
  add('README.md', makeReadme(spec));
  add('LICENSE', `MIT License\n\nCopyright (c) ${new Date().getFullYear()} Pistil AI\n`);

  add('src/main/resources/META-INF/mods.toml', `modLoader="javafml"
loaderVersion="[47,)"
license="MIT"

[[mods]]
modId="${modId}"
version="1.0.0"
displayName="${spec.name}"
description='''${spec.summary.replace(/'/g, "''")}'''

[[dependencies.${modId}]]
    modId="forge"
    mandatory=true
    versionRange="[47,)"
    ordering="NONE"
    side="BOTH"

[[dependencies.${modId}]]
    modId="minecraft"
    mandatory=true
    versionRange="[1.20.1,1.21)"
    ordering="NONE"
    side="BOTH"
`);
  add('src/main/resources/pack.mcmeta', JSON.stringify({ pack: { description: spec.name + ' resources', pack_format: PACK_FORMAT } }, null, 2));

  add(base + '/' + modId.replace(/(^|_)([a-z])/g, (_, __, c) => c.toUpperCase()) + 'Mod.java', `package ${pkg};

import com.mojang.logging.LogUtils;
import net.minecraftforge.eventbus.api.IEventBus;
import net.minecraftforge.fml.common.Mod;
import net.minecraftforge.fml.javafmlmod.FMLJavaModLoadingContext;
import org.slf4j.Logger;

@Mod(${modId.replace(/(^|_)([a-z])/g, (_, __, c) => c.toUpperCase())}Mod.MODID)
public class ${modId.replace(/(^|_)([a-z])/g, (_, __, c) => c.toUpperCase())}Mod {
    public static final String MODID = "${modId}";
    private static final Logger LOGGER = LogUtils.getLogger();

    public ${modId.replace(/(^|_)([a-z])/g, (_, __, c) => c.toUpperCase())}Mod() {
        IEventBus bus = FMLJavaModLoadingContext.get().getModEventBus();
        ModItems.ITEMS.register(bus);
        ModBlocks.BLOCKS.register(bus);
        ModCreativeTabs.TABS.register(bus);
        LOGGER.info("{} loaded", MODID);
    }
}
`);

  add(base + '/ModItems.java', `package ${pkg};

import net.minecraft.world.item.BlockItem;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.SwordItem;
import net.minecraft.world.item.PickaxeItem;
import net.minecraft.world.item.AxeItem;
import net.minecraft.world.item.ShovelItem;
import net.minecraft.world.item.Tiers;
import net.minecraft.world.item.Rarity;
import net.minecraftforge.registries.DeferredRegister;
import net.minecraftforge.registries.ForgeRegistries;
import net.minecraftforge.registries.RegistryObject;

public class ModItems {
    public static final DeferredRegister<Item> ITEMS = DeferredRegister.create(ForgeRegistries.ITEMS, ${javaStr(modId)});

${itemRegs}
${blockItemRegs}
}
`);

  add(base + '/ModBlocks.java', `package ${pkg};

import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.state.BlockBehaviour;
import net.minecraftforge.registries.DeferredRegister;
import net.minecraftforge.registries.ForgeRegistries;
import net.minecraftforge.registries.RegistryObject;

public class ModBlocks {
    public static final DeferredRegister<Block> BLOCKS = DeferredRegister.create(ForgeRegistries.BLOCKS, ${javaStr(modId)});

${blockRegs}
}
`);

  add(base + '/ModCreativeTabs.java', `package ${pkg};

import net.minecraft.core.registries.Registries;
import net.minecraft.network.chat.Component;
import net.minecraft.world.item.CreativeModeTab;
import net.minecraft.world.item.ItemStack;
import net.minecraftforge.registries.DeferredRegister;
import net.minecraftforge.registries.RegistryObject;

public class ModCreativeTabs {
    public static final DeferredRegister<CreativeModeTab> TABS = DeferredRegister.create(Registries.CREATIVE_MODE_TAB, ${javaStr(modId)});

    public static final RegistryObject<CreativeModeTab> MAIN = TABS.register("main", () -> CreativeModeTab.builder()
            .title(Component.translatable("itemGroup.${modId}"))
            .icon(() -> new ItemStack(${firstStack}))
            .displayItems((params, output) -> {
${creativeAdds}
            }).build());
}
`);

  const langZh = {};
  const langEn = {};
  langZh['itemGroup.' + modId] = spec.name;
  langEn['itemGroup.' + modId] = spec.name;
  for (const it of itemEntries) {
    langZh['item.' + modId + '.' + it.id] = it.name;
    langEn['item.' + modId + '.' + it.id] = it.name;
  }
  for (const b of blockEntries) {
    langZh['block.' + modId + '.' + b.id] = b.name;
    langEn['block.' + modId + '.' + b.id] = b.name;
  }
  add('src/main/resources/assets/' + modId + '/lang/zh_cn.json', JSON.stringify(langZh, null, 2));
  add('src/main/resources/assets/' + modId + '/lang/en_us.json', JSON.stringify(langEn, null, 2));

  for (const it of itemEntries) {
    const model = it.kind === 'sword' ? 'item/handheld' : 'item/generated';
    add('src/main/resources/assets/' + modId + '/models/item/' + it.id + '.json', JSON.stringify({ parent: 'minecraft:' + model, textures: { layer0: modId + ':item/' + it.id } }, null, 2));
    add('src/main/resources/assets/' + modId + '/textures/item/' + it.id + '.png', it.kind === 'sword' ? paintSword({ primary: spec.theme.primary, secondary: spec.theme.secondary, glow: spec.theme.glow }) : paintGem({ primary: spec.theme.primary, secondary: spec.theme.secondary, glow: spec.theme.glow }));
    add('src/main/resources/data/' + modId + '/recipes/' + it.id + '.json', recipeJson(it, modId));
  }
  for (const b of blockEntries) {
    add('src/main/resources/assets/' + modId + '/blockstates/' + b.id + '.json', JSON.stringify({ variants: { '': { model: modId + ':block/' + b.id } } }, null, 2));
    add('src/main/resources/assets/' + modId + '/models/block/' + b.id + '.json', JSON.stringify({ parent: 'minecraft:block/cube_all', textures: { all: modId + ':block/' + b.id } }, null, 2));
    add('src/main/resources/assets/' + modId + '/textures/block/' + b.id + '.png', paintBlock({ primary: spec.theme.primary, secondary: spec.theme.secondary, glow: spec.theme.glow }));
    add('src/main/resources/data/' + modId + '/recipes/' + b.id + '.json', blockRecipeJson(b, modId));
  }
  return { files, readme: makeReadme(spec) };
}

function itemCtor(it) {
  const props = 'new Item.Properties().stacksTo(1).rarity(Rarity.' + it.rarity.toUpperCase() + ')';
  if (it.kind === 'sword') return 'new SwordItem(Tiers.DIAMOND, ' + it.attack + ', ' + it.speed + 'f, ' + props + ')';
  if (it.kind === 'pickaxe') return 'new PickaxeItem(Tiers.DIAMOND, ' + it.attack + ', ' + it.speed + 'f, ' + props + ')';
  if (it.kind === 'axe') return 'new AxeItem(Tiers.DIAMOND, ' + (it.attack + 2) + 'f, ' + (it.speed + 0.8) + 'f, ' + props + ')';
  if (it.kind === 'shovel') return 'new ShovelItem(Tiers.DIAMOND, ' + (it.attack - 1) + 'f, ' + (it.speed + 0.4) + 'f, ' + props + ')';
  return 'new Item(' + props + ')';
}
function recipeJson(it, modId) {
  const key = it.material.split(':')[0] === 'minecraft' ? it.material : 'minecraft:iron_ingot';
  const pattern = it.kind === 'sword' ? ['X', 'X', 'S'] : ['XXX', 'XSX', ' S '];
  const out = { type: 'minecraft:crafting_shaped', pattern, key: { X: { item: key }, S: { item: 'minecraft:stick' } }, result: { item: modId + ':' + it.id, count: 1 } };
  if (it.kind !== 'sword') out.pattern = ['XXX', 'XSX', ' S '];
  return JSON.stringify(out, null, 2);
}
function blockRecipeJson(b, modId) {
  const key = b.material.split(':')[0] === 'minecraft' ? b.material : 'minecraft:iron_ingot';
  return JSON.stringify({ type: 'minecraft:crafting_shaped', pattern: ['XX', 'XX'], key: { X: { item: key } }, result: { item: modId + ':' + b.id, count: 1 } }, null, 2);
}

function makeReadme(spec) {
  const items = spec.items.map((it) => `- ${it.name}（\`${spec.modId}:${it.id}\`）：${it.kind}，攻击 ${it.attack}，攻速 ${it.speed}，稀有度 ${it.rarity}`).join('\n') || '- 无物品';
  const blocks = spec.blocks.map((b) => `- ${b.name}（\`${spec.modId}:${b.id}\`）：亮度 ${b.light}，硬度 ${b.hardness}`).join('\n') || '- 无方块';
  return `# ${spec.name}

${spec.summary}

- 模组 ID：\`${spec.modId}\`
- 目标：Minecraft ${MC_VERSION} / Forge ${FORGE_VERSION} / Java 17
- 由 Pistil Launcher「AI 造 Mod」生成

## 内容

${items}

${blocks}

## 构建

1. 用 IntelliJ IDEA 打开本文件夹（或使用 Forge MDK 的 Gradle Wrapper 覆盖本目录的 build.gradle/settings.gradle）。
2. 等待 Gradle 同步完成。
3. 运行 \`gradlew build\`（如果项目里没有 gradlew，请从 Forge 1.20.1 MDK 复制 gradle/wrapper 与 gradlew）。
4. 产物在 \`build/libs/${spec.modId}-1.0.0.jar\`。

## 安装

把 \`build/libs/${spec.modId}-1.0.0.jar\` 放进 \`mods\` 文件夹，使用 Forge ${MC_VERSION} 启动。

## 物品/方块

${items}

${blocks}

## 配方

- 物品使用工作台合成，材料默认是紫水晶碎片/铁锭 + 木棍。
- 方块使用 2×2 材料合成。
- 具体配方在 \`src/main/resources/data/${spec.modId}/recipes/\`。

## 贴图与模型

- 物品贴图：\`assets/${spec.modId}/textures/item/*.png\`
- 方块贴图：\`assets/${spec.modId}/textures/block/*.png\`
- 物品模型：\`assets/${spec.modId}/models/item/*.json\`
- 方块模型/状态：\`assets/${spec.modId}/models/block/\`、\`blockstates/\`

## 改内容

- 改名字：\`assets/${spec.modId}/lang/zh_cn.json\`
- 改颜色/重画贴图：直接替换 16×16 PNG
- 改属性：\`src/main/java/com/pistil/ai/${spec.modId}/ModItems.java\`

> 说明：这是可构建的 Forge 工程源码，不是已编译的 jar；需要 Gradle 构建一次。
`;
}

/* ---------------- ZIP（store） ---------------- */
function makeZip(files) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, data] of Object.entries(files)) {
    const nameBuf = Buffer.from(name.replace(/\\/g, '/'), 'utf8');
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(0, 8);
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    local.push(lh, nameBuf, data);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  const count = Object.keys(files).length;
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(count, 8);
  eocd.writeUInt16LE(count, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cdBuf, eocd]);
}

/* ---------------- 入口 ---------------- */
async function generate({ description, model, consent } = {}) {
  const text = clampText(description, 1200);
  if (!text) throw new Error('请先描述你想要的模组');
  const mode = ['full', 'plan', 'confirm'].includes(consent) ? consent : 'full';
  let spec;
  let usedAI = false;
  let aiError = '';
  try {
    spec = await planWithAI(text, model);
    usedAI = spec.source === 'ai';
  } catch (err) {
    aiError = String(err && err.message || err);
    spec = normalizeSpec(fallbackSpec(text), text);
    spec.source = 'local';
  }
  spec.modId = safeId(spec.modId, 'ai_artifacts');
  const project = buildProject(spec);
  const files = project.files;
  const fileList = Object.keys(files).sort();
  if (mode === 'plan') {
    return {
      ok: true, plan: true, spec, usedAI, aiError,
      files: fileList.map((name) => ({ name, size: files[name].length })),
      readme: project.readme
    };
  }
  const base = paths.ensure(paths.dirs.root(), 'mod-factory');
  let dir = path.join(base, spec.modId);
  let n = 1;
  while (fs.existsSync(dir)) dir = path.join(base, spec.modId + '-' + (++n));
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, data] of Object.entries(files)) {
    const target = path.join(dir, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
  }
  const zipPath = dir + '.zip';
  try { fs.writeFileSync(zipPath, makeZip(files)); } catch (_) { /* zip optional */ }
  return {
    ok: true, plan: false, folder: dir, zip: fs.existsSync(zipPath) ? zipPath : '',
    spec, usedAI, aiError,
    files: fileList.map((name) => ({ name, size: files[name].length })),
    readme: project.readme
  };
}

/* ---------------- 自动构建 + 进游戏测试 ---------------- */
function findJdk17() {
  const roots = [
    process.env.JAVA17_HOME, process.env.JAVA_HOME,
    'C:\\jdks', 'C:\\Program Files\\Java',
    path.join(process.env.USERPROFILE || '', 'jdks'),
    path.join(process.env.USERPROFILE || '', '.jdks'),
    'D:\\ac-tools\\jdk',
    paths.dirs.java(),
  ].filter(Boolean);
  const seen = new Set();
  const check = (dir) => {
    if (!dir || seen.has(dir)) return false;
    seen.add(dir);
    const javac = path.join(dir, 'bin', 'javac.exe');
    if (!fs.existsSync(javac)) return false;
    try {
      const release = fs.readFileSync(path.join(dir, 'release'), 'utf8');
      if (!/JAVA_VERSION="17[.\"]/.test(release)) return false;
    } catch (_) {
      if (!/\b17\b/.test(path.basename(dir))) return false;
    }
    return true;
  };
  for (const root of roots) {
    if (check(root)) return root;
    let entries = [];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const dir = path.join(root, e.name);
      if (check(dir)) return dir;
    }
  }
  return '';
}

function killTree(pid) {
  try { spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }); } catch (_) { /* ignore */ }
}
function runCommand(command, cwd, env, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn('cmd.exe', ['/d', '/s', '/c', command], {
      cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let settled = false;
    const append = (b) => { out += b.toString('utf8'); if (out.length > 200000) out = out.slice(-200000); };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      killTree(child.pid);
      resolve({ code: -1, timeout: true, output: out });
    }, timeoutMs);
    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: -1, output: out + '\n' + e.message });
    });
    child.on('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: code == null ? -1 : code, output: out });
    });
  });
}
function findBuiltJar(folder) {
  const dir = path.join(folder, 'build', 'libs');
  try {
    const jars = fs.readdirSync(dir).filter((n) => n.endsWith('.jar') && !n.includes('sources') && !n.includes('javadoc'));
    return jars.length ? path.join(dir, jars[0]) : '';
  } catch (_) { return ''; }
}

async function autoTestProject(folder, modId) {
  const jdk = findJdk17();
  const gradlew = path.join(folder, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
  const env = { ...process.env, JAVA_HOME: jdk || process.env.JAVA_HOME || '', PATH: jdk ? path.join(jdk, 'bin') + ';' + (process.env.PATH || '') : process.env.PATH || '' };
  const build = { status: 'skipped', detail: '' };
  if (!jdk) {
    build.detail = '未找到 JDK 17（只找到 JRE 或 Java 21）；无法自动编译。';
    return { build, game: { status: 'skipped', detail: '没有 JDK 17，未进行游戏内测试。' }, jdk: '' };
  }
  if (!fs.existsSync(gradlew)) {
    build.detail = '工程缺少 Gradle Wrapper。';
    return { build, game: { status: 'skipped', detail: '没有 gradlew，未进行游戏内测试。' }, jdk };
  }
  build.status = 'running';
  const b = await runCommand('gradlew.bat build --no-daemon --console=plain -Porg.gradle.java.installations.paths="' + jdk + '"', folder, env, 300000);
  const jar = findBuiltJar(folder);
  if (b.code === 0 && jar) {
    build.status = 'ok';
    build.jar = jar;
    build.detail = '已构建：' + path.basename(jar);
  } else {
    build.status = 'failed';
    build.detail = (b.timeout ? '构建超时。' : '构建失败。') + ' ' + String(b.output || '').slice(-600);
    return { build, game: { status: 'skipped', detail: '构建失败，未启动游戏。' }, jdk };
  }

  const runDir = path.join(folder, 'run');
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, 'eula.txt'), 'eula=true\n', 'utf8');
  fs.writeFileSync(path.join(runDir, 'server.properties'), [
    'server-port=25571', 'online-mode=false', 'level-name=modtest', 'level-type=minecraft\\:flat',
    'spawn-protection=0', 'max-tick-time=-1', 'enable-command-block=true', 'motd=Pistil AI Mod Test',
  ].join('\n'), 'utf8');
  const logPath = path.join(runDir, 'logs', 'latest.log');
  try { fs.rmSync(logPath, { force: true }); } catch (_) { /* ignore */ }
  const game = { status: 'running', detail: '正在启动 Forge 服务端测试…' };
  const child = spawn('cmd.exe', ['/d', '/s', '/c', 'gradlew.bat runServer --no-daemon --console=plain --args=--nogui'], {
    cwd: folder, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  const append = (b) => { out += b.toString('utf8'); if (out.length > 160000) out = out.slice(-160000); };
  child.stdout.on('data', append);
  child.stderr.on('data', append);
  const started = Date.now();
  return await new Promise((resolve) => {
    let settled = false;
    const finish = (status, detail) => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      killTree(child.pid);
      game.status = status;
      game.detail = detail;
      try { fs.rmSync(path.join(folder, 'run'), { recursive: true, force: true }); } catch (_) { /* test dir */ }
      resolve({ build, game, jdk });
    };
    const poll = setInterval(() => {
      let text = '';
      try { text = fs.readFileSync(logPath, 'utf8'); } catch (_) { text = out; }
      if (/Done \(/.test(text) && new RegExp(modId + '.*loaded|com\\.pistil\\.ai\\.' + modId, 'i').test(text)) {
        finish('ok', 'Forge 服务端已加载并进入 Done 状态。');
      } else if (Date.now() - started > 180000) {
        finish('failed', '游戏内测试超时（180 秒）。');
      } else if (child.exitCode != null) {
        finish('failed', '测试进程退出：' + String(out || text).slice(-500));
      }
    }, 500);
    child.on('error', (e) => finish('failed', e.message));
  });
}


async function testProject(folder) {
  const root = String(folder || '');
  if (!root || !fs.existsSync(root)) throw new Error('工程目录不存在');
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail: detail || '' });
  const has = (rel) => fs.existsSync(path.join(root, rel));
  add('结构', has('build.gradle') && has('README.md') && has('src/main/resources/META-INF/mods.toml'), 'build.gradle / README / mods.toml');
  const jsonFiles = [];
  const pngFiles = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.json')) jsonFiles.push(p);
      else if (e.name.endsWith('.png')) pngFiles.push(p);
    }
  };
  walk(root);
  let jsonOk = true, jsonBad = '';
  for (const p of jsonFiles) {
    try { JSON.parse(fs.readFileSync(p, 'utf8')); }
    catch (e) { jsonOk = false; jsonBad = path.relative(root, p) + ': ' + e.message; break; }
  }
  add('JSON', jsonOk, jsonOk ? jsonFiles.length + ' 个文件可解析' : jsonBad);
  let pngOk = true, pngBad = '';
  for (const p of pngFiles) {
    const b = fs.readFileSync(p);
    if (b.length < 24 || b.readUInt32BE(0) !== 0x89504e47 || b.readUInt32BE(16) !== 16 || b.readUInt32BE(20) !== 16) {
      pngOk = false; pngBad = path.relative(root, p) + ' 不是 16×16 PNG';
      break;
    }
  }
  add('贴图', pngOk, pngFiles.length + ' 张 16×16 PNG');
  const javaFiles = [];
  (function walkJava(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walkJava(p);
      else if (e.name.endsWith('.java')) javaFiles.push(p);
    }
  })(path.join(root, 'src', 'main', 'java'));
  const javaText = javaFiles.map((p) => fs.readFileSync(p, 'utf8')).join('\n');
  add('Java 源码', javaFiles.length > 0 && /@Mod\(/.test(javaText) && /DeferredRegister/.test(javaText), javaFiles.length + ' 个类');
  let recipeCount = 0;
  (function countRecipes(dir) {
    try {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) countRecipes(path.join(dir, e.name));
        else if (e.name.endsWith('.json')) recipeCount++;
      }
    } catch (_) { /* ignore */ }
  })(path.join(root, 'src', 'main', 'resources', 'data'));
  add('配方', recipeCount > 0, recipeCount + ' 个配方文件');
  let modId = '';
  try {
    const toml = fs.readFileSync(path.join(root, 'src', 'main', 'resources', 'META-INF', 'mods.toml'), 'utf8');
    const mm = toml.match(/modId\s*=\s*"([^"]+)"/);
    if (mm) modId = mm[1];
  } catch (_) { /* ignore */ }
  if (modId && checks.every((c) => c.ok)) {
    const auto = await autoTestProject(root, modId);
    return { ok: true, passed: auto.build.status === 'ok' && auto.game.status === 'ok', checks, build: auto.build, game: auto.game, jdk: auto.jdk };
  }
  return {
    ok: true,
    passed: false,
    checks,
    build: { status: 'skipped', detail: '文件自检未通过，未尝试构建。' },
    game: { status: 'skipped', detail: '未进行游戏内测试。' },
  };
}

module.exports = { generate, fallbackSpec, normalizeSpec, buildProject, makeZip, testProject };
