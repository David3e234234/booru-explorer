import fs from 'fs';
import path from 'path';
import { fetchSafe, discardResponse } from './network.js';
import { extractAuthor as extractAuthorFromSource, decodeHtmlEntities, isNoiseHandle } from './tagHelpers.js';
import { resolveBooruTagTypes, getCachedTagType, TAG_TYPE } from '../services/booruTagTypeService.js';
import { getSettings, listFavoriteAuthorCollections } from '../services/storageService.js';
import { CACHE_DIR } from '../config/constants.js';

// Cache of the global tag map (1 = artist, 3 = copyright, 4 = character, 0 = general, 6 = meta)
let globalTagMap = null;
let isLoadingMap = null;
let lastFetchedTime = 0;

const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const TAGS_SUMMARY_CACHE_FILE = path.join(CACHE_DIR, 'tags_summary.json');

export const KNOWN_EXTRA_TAGS = {
  // Popular artists, animators and studios
  minus8: 1,
  derpixon: 1,
  'zone-sama': 1,
  zone_sama: 1,
  diives: 1,
  vic_bw: 1,
  vicineko: 1,
  the_atko: 1,
  atko: 1,
  misfitbite: 1,
  saucifer3d: 1,
  saucifer: 1,
  dorahdew: 1,
  eatwaffles: 1,
  nyantastic: 1,
  redmoa: 1,
  afrobull: 1,
  general_zoi: 1,
  kuroodod: 1,
  nagoonimate: 1,
  slymr: 1,
  dross: 1,
  incase: 1,
  geiru: 1,
  merunyaa: 1,
  kamome: 1,
  hirame: 1,
  asagi: 1,
  cutesexyrobutts: 1,
  sakimichan: 1,
  dishwasher1910: 1,
  quasarturkey: 1,
  krekkov: 1,
  heartbreak_juan: 1,
  maplestar: 1,
  telepurte: 1,
  atdan: 1,
  yd: 1,
  as109: 1,
  raiko: 1,
  redrop: 1,
  wlop: 1,
  artgerm: 1,
  alp: 1,
  mignon: 1,
  cubex55: 1,
  fugtrup: 1,
  tororo: 1,
  fkey: 1,
  hews: 1,
  hiten: 1,
  sydsnap: 1,
  tiv: 1,
  reina: 1,
  ciloranko: 1,
  krenz_cushart: 1,
  mika_pikazo: 1,
  anmi: 1,
  rurudo: 1,
  mocha: 1,
  shirabii: 1,
  pocomi: 1,
  kantoku: 1,
  tony_taka: 1,
  doridoriko: 1,
  doridoriko_koi: 1,
  misuzugon: 1,
  raytracingva: 1,
  fantox: 1,
  shiro_3d: 1,
  somaria: 1,
  hgh: 1,
  vsh: 1,
  lillst: 1,
  snooblue: 1,
  smudge_and_frank: 1,
  'dd_dd_(niku1112s)': 1,
  dd_dd: 1,
  niku1112s: 1,
  mastapov: 1,
  nsfw_sonia_va: 1,

  // Popular franchises, publishers, studios and series (copyright)
  mihoyo: 3,
  hoyoverse: 3,
  'type-moon': 3,
  typemoon: 3,
  nintendo: 3,
  capcom: 3,
  bandai_namco: 3,
  square_enix: 3,
  sega: 3,
  konami: 3,
  atlus: 3,
  fromsoftware: 3,
  valve: 3,
  riot_games: 3,
  blizzard: 3,
  epic_games: 3,
  arc_system_works: 3,
  snk: 3,
  koei_tecmo: 3,
  marvel: 3,
  dc_comics: 3,
  disney: 3,
  sanrio: 3,
  studio_trigger: 3,
  trigger: 3,
  kyoto_animation: 3,
  kyoani: 3,
  cloverworks: 3,
  ufotable: 3,
  mappa: 3,
  'a-1_pictures': 3,
  wit_studio: 3,
  shaft: 3,
  bones: 3,
  madhouse: 3,
  toei_animation: 3,
  gainax: 3,
  sunrise: 3,
  doga_kobo: 3,
  'production_i.g': 3,
  'j.c.staff': 3,
  feel: 3,
  silver_link: 3,
  kuro_games: 3,
  yostar: 3,
  manjuu: 3,
  hypergryph: 3,
  shift_up: 3,
  project_moon: 3,
  hololive: 3,
  nijisanji: 3,
  vshojo: 3,
  genshin_impact: 3,
  honkai_star_rail: 3,
  honkai_impact_3rd: 3,
  zenless_zone_zero: 3,
  wuthering_waves: 3,
  blue_archive: 3,
  fate_grand_order: 3,
  miside: 3,
  'fate/grand_order': 3,
  'fate_(series)': 3,
  fate_stay_night: 3,
  azur_lane: 3,
  arknights: 3,
  nikke: 3,
  'goddess_of_victory:_nikke': 3,
  overwatch: 3,
  overwatch_2: 3,
  league_of_legends: 3,
  pokemon: 3,
  pocket_monsters: 3,
  touhou: 3,
  touhou_project: 3,
  vocaloid: 3,
  idolmaster: 3,
  the_idolmaster: 3,
  'the_idolm@ster': 3,
  'love_live!': 3,
  'love_live!_sunshine!!': 3,
  'love_live!_superstar!!': 3,
  granblue_fantasy: 3,
  kantai_collection: 3,
  chainsaw_man: 3,
  jujutsu_kaisen: 3,
  demon_slayer: 3,
  kimetsu_no_yaiba: 3,
  my_hero_academia: 3,
  boku_no_hero_academia: 3,
  naruto: 3,
  naruto_shippuuden: 3,
  one_piece: 3,
  bleach: 3,
  dragon_ball: 3,
  dragon_ball_z: 3,
  dragon_ball_super: 3,
  final_fantasy: 3,
  final_fantasy_vii: 3,
  final_fantasy_xiv: 3,
  persona: 3,
  persona_3: 3,
  persona_4: 3,
  persona_5: 3,
  nier: 3,
  nier_automata: 3,
  'nier:automata': 3,
  danganronpa: 3,
  rwby: 3,
  spy_x_family: 3,
  sousou_no_frieren: 3,
  frieren: 3,
  dungeon_meshi: 3,
  delicious_in_dungeon: 3,
  evangelion: 3,
  neon_genesis_evangelion: 3,
  cyberpunk: 3,
  cyberpunk_2077: 3,
  'cyberpunk:_edgerunners': 3,
  elden_ring: 3,
  dark_souls: 3,
  bloodborne: 3,
  monster_hunter: 3,
  zelda: 3,
  the_legend_of_zelda: 3,
  mario: 3,
  super_mario: 3,
  sonic_the_hedgehog: 3,
  street_fighter: 3,
  tekken: 3,
  guilty_gear: 3,
  dead_or_alive: 3,
  atelier: 3,
  tales_of: 3,
  xenoblade: 3,
  xenoblade_chronicles: 3,
  fire_emblem: 3,
  fire_emblem_heroes: 3,
  fire_emblem_three_houses: 3,
  girls_frontline: 3,
  'princess_connect!': 3,
  'princess_connect!_re:dive': 3,
  'bang_dream!': 3,
  project_sekai: 3,
  uma_musume: 3,
  uma_musume_pretty_derby: 3,
  'bocchi_the_rock!': 3,
  oshi_no_ko: 3,
  mushoku_tensei: 3,
  sword_art_online: 3,
  're:zero': 3,
  're:zero_kara_hajimeru_isekai_seikatsu': 3,
  konosuba: 3,
  fate: 3,
  hololive_en: 3,
  hololive_jp: 3,
  hololive_id: 3
};

export const LOCATION_BY_NOUNS = new Set([
  'window', 'bed', 'door', 'river', 'sea', 'ocean', 'water', 'pool', 'tree', 'trees',
  'wall', 'mirror', 'table', 'chair', 'couch', 'sofa', 'fireplace', 'fence', 'stairs',
  'beach', 'lake', 'road', 'car', 'counter', 'railing', 'pole', 'curtain', 'pillar',
  'bridge', 'balcony', 'desk', 'bookshelf', 'shelf', 'sink', 'bathtub', 'shower',
  'cliff', 'rock', 'forest', 'field', 'grass', 'bench', 'steps', 'gate', 'street'
]);

export const GENERIC_NON_ARTIST_TAGS = new Set([
  '2d', '3d', 'art', 'artwork', 'animation', 'video', 'sound', 'audio', 'highres', 'lowres', 
  'no_sound', 'soundless', 'silent_video', 'has_sound', 'with_sound',
  'fog', 'nylon', 'wool', 'cotton', 'silk', 'latex', 'leather', 'denim', 'rubber', 'smoke', 'steam', 'rain', 'snow', 'wind', 'shadow',
  'comic', 'parody', 'original', 'cosplay', 'edit', 'cg', 'illustration', 'sketch', 
  'webm', 'gif', 'png', 'jpg', 'jpeg', 'webp', 'mp4', 'psd', 'clip', 'sai', 'c4d', 'blend',
  'zip', 'rar', '7z', 'tar', 'pack', 'reward', 'tier', 'patreon', 'fanbox', 'fantia', 'boosty', 'gumroad', 'subscribestar',
  'ai_generated', 'ai', 'unknown', 'anonymous', 'various', 'bad_id', 'bad_link', 'translated', 'translation', 'sample', 'thumbnail',
  'throat', 'oral', 'solo', 'female', 'male', 'breasts', 'nipples', 'pussy', 'penis', 'anal', 'hentai', 'r18', 'nsfw', 'sfw',
  'selfie', 'wip', 'alt', 'version', 'ver', 'set', 'bundle', 'part', 'vol', 'volume',
  'preview', 'trailer', 'teaser', 'short', 'commission', 'leak', 'remastered', 'fan_animation', 'gameplay', 'no_ai', 'voiced',
  'overwatch', 'pokemon', 'genshin_impact', 'honkai_star_rail', 'zenless_zone_zero', 'wuthering_waves', 'resident_evil', 
  'final_fantasy', 'cyberpunk', 'nier', 'nier_automata', 'league_of_legends', 'touhou', 'fate', 'naruto', 'one_piece', 'bleach',
  'artist_request', 'artist request', 'source_request', 'source request', 'character_request', 'character request', 'copyright_request', 'meta_request',
  'drinking', 'eating', 'sleeping', 'reading', 'cooking', 'swimming', 'singing', 'dancing', 'walking', 'running',
  ...LOCATION_BY_NOUNS
]);

export const META_KEYWORDS = new Set([
  // Resolution and quality
  'highres', 'high_res', 'absurdres', 'superabsurdres', 'incredibly_absurdres', 'lowres', 'low_res', 'downscaled', 'lossless', '4k', '8k', 'hd', '60fps', 
  'ultra_high_res', 'bad_quality', 'poor_quality', 'huge_filesize', 'large_filesize', 'webp_artifacts', 'jpeg_artifacts', 'bad_aspect_ratio', 'dated',
  'alpha_channel', 'transparent_background', 'transparent', 'vector', 'vector_trace', 'monochrome', 'monochromatic', 'greyscale',
  'silhouette', 'photomosaic', 'zoom_layer', '3d', 'figure', 'photo', 'calendar', 'sketch', 'lineart', 'traditional_media', 'digital_media',
  'official_style', 'anthology', 'magazine_cover', 'text_focus', 'bad_anatomy', 'cropped',
  
  // Media types and formats
  'sound', 'audio', 'video', 'animated', 'animation', 'ugoira', 'web_audio', 'has_sound', 'with_sound', 
  'no_sound', 'soundless', 'silent_video',
  'muted', 'loop', 'silent', 'mp4', 'webm', 'gif', 'flash', 'swf', 'apng', 'interactive',
  
  // Text, language and translations
  'translated', 'partially_translated', 'translation_request', 'commentary', 'commentary_request', 'partial_commentary',
  'check_commentary', 'check_my_note', 'annotated', 'hard_translated', 'text', 'subtitles', 'rus_sub', 'eng_sub', 
  'speech_bubble', 'watermark', 'sample', 'thumbnail', 'signature', 'username', 'artist_name', 'character_name', 'url', 'web_address', 
  'timestamp', 'twitter_username', 'pixiv_id', 'bad_pixiv_id', 'bad_id', 'bad_link', 'bad_source', 
  'source_request', 'source request', 'source_needed', 'tagme', 'duplicate', 'third-party_edit', 'edit', 'official_art', 
  'scan', 'magazine_scan', 'wallpaper', 'artbook', 'cover', 'doujinshi_cover', 'comic', 'manga', 'multi-panel', 
  'column_layout', 'page_number', 'omake', 'logo', 'signed', 'censored', 'uncensored', 'mosaic_censoring', 'bar_censor',

  // Platforms and monetization
  'patreon', 'patreon_reward', 'patreon_logo', 'patreon_username', 'fanbox', 'fanbox_reward', 
  'fantia', 'fantia_reward', 'boosty', 'gumroad', 'subscribestar', 'skeb', 'ci-en', 'afdian', 'ko-fi',
  'psd', 'clip', 'zip', 'rar', '7z', 'pack', 'reward', 'tier',

  // AI detection & metadata
  'ai_generated', 'ai_assisted', 'created_by_ai', 'stable_diffusion', 'novelai', 'midjourney', 'dall-e', 'dall-e_3', 'synthetic',

  // Tag requests
  'artist_request', 'artist request', 'character_request', 'character request', 'copyright_request', 'copyright request', 'meta_request', 'source_needed'
]);

export const CHARACTER_VARIANT_WORDS = new Set([
  'bride', 'maid', 'swimsuit', 'bikini', 'bunny', 'bunny_girl', 'catgirl', 'nurse', 'police',
  'school', 'casual', 'costume', 'outfit', 'dress', 'uniform', 'armor', 'alter', 'append',
  'form', 'mode', 'style', 'summer', 'winter', 'spring', 'fall', 'autumn', 'halloween',
  'christmas', 'xmas', 'new_year', 'santa', 'young', 'adult', 'child', 'older', 'glasses',
  'portrait', 'concept', 'idol', 'race_queen', 'cheerleader', 'gym_uniform', 'miko', 'nun',
  'waitress', 'teacher', 'office_lady', 'valkyrie', 'knight', 'magical_girl', 'monster_girl',
  'demon', 'angel', 'vampire', 'succubus', 'witch', 'cyborg', 'robot', 'android', 'chibi',
  'goth', 'punk', 'steampunk', 'yukata', 'kimono', 'apron', 'lingerie', 'underwear', 'pajamas',
  'sleepwear', 'barefoot', 'hoodie', 'jacket', 'coat', 'sweater', 'shirt', 'skirt', 'shorts'
]);

const ARTIST_SUFFIXES = [
  '_(artist)', '_(creator)', '_(circle)', '_(studio)', '_(animator)', '_(mangaka)', '_(illustrator)',
  '_(voice_actor)', '_(voice)', '_(va)', '_(audio)', '_(sound)', '_(music)', '_(sfx)', '_(vocal)',
  '_va', '_voice', '_sfx', '_sound', '_audio'
];
const COPYRIGHT_SUFFIXES = ['_(series)', '_(game)', '_(anime)', '_(manga)', '_(vtuber)', '_(novel)', '_(comic)', '_(franchise)', '_(project)', '_(visual_novel)', '_(light_novel)', '_(web_novel)', '_(mobile_game)'];
const META_SUFFIXES = ['_(medium)', '_(style)', '_(artwork)'];
const CHARACTER_SUFFIXES = ['_(character)', '_(cosplay)', '_(person)', '_(actor)', '_(actress)'];

const RESERVED_PAREN_WORDS = new Set([
  'artist', 'creator', 'circle', 'studio', 'animator', 'mangaka', 'illustrator', 'doujin_circle', 'cosplayer',
  'voice_actor', 'voice', 'va', 'audio', 'sound', 'music', 'sfx', 'vocal',
  'series', 'game', 'anime', 'manga', 'vtuber', 'novel', 'comic', 'franchise', 'project', 'visual_novel', 'light_novel', 'web_novel', 'mobile_game', 'company', 'label', 'universe',
  'medium', 'style', 'artwork',
  'character', 'cosplay', 'person', 'actor', 'actress',
  'fruit', 'food', 'animal', 'vehicle', 'object', 'clothing', 'instrument', 'weapon', 'anatomy', 'pose', 'hair', 'eyes', 'color', 'background', 'furniture', 'disambiguation',
  ...CHARACTER_VARIANT_WORDS
]);

export const COMMON_DESCRIPTOR_WORDS = new Set([
  'girl', 'girls', 'boy', 'boys', 'solo', 'duo', 'group', 'multiple_girls', 'multiple_boys',
  'hair', 'eyes', 'skin', 'breasts', 'penis', 'pussy', 'thighs', 'ass', 'butt', 'feet', 'legs', 'tail', 'ears', 'horns', 'wings',
  'dress', 'shirt', 'skirt', 'pants', 'boots', 'gloves', 'socks', 'thighhighs', 'panties', 'bra', 'swimsuit', 'bikini', 'uniform', 'outfit', 'costume', 'hat', 'collar',
  'red', 'blue', 'green', 'black', 'white', 'blonde', 'brown', 'purple', 'pink', 'yellow', 'orange', 'silver', 'grey', 'gray',
  'long', 'short', 'big', 'small', 'huge', 'flat', 'thick', 'thin', 'tall',
  'standing', 'sitting', 'lying', 'kneeling', 'looking_at_viewer', 'smile', 'blush', 'holding', 'open_mouth', 'closed_eyes',
  'drinking', 'eating', 'sleeping', 'reading', 'cooking', 'swimming', 'singing', 'dancing', 'walking', 'running',
  'cum', 'oral', 'anal', 'vaginal', 'handjob', 'blowjob', 'creampie', 'paizuri', 'fingering', 'masturbation', 'sex', 'nude', 'naked',
  'indoors', 'outdoors', 'simple_background', 'white_background', 'black_background', 'bed', 'room', 'couch', 'table',
  'censored', 'uncensored', 'mosaic_censoring', 'bar_censor',
  'freckles', 'fangs', 'claws', 'tan', 'mole', 'scar', 'glasses', 'piercing', 'ring', 'rings',
  'jewelry', 'necklace', 'earrings', 'bracelet', 'choker', 'ribbon', 'bow', 'hairband', 'barefoot',
  'laughing', 'crying', 'panting', 'gasping', 'screaming', 'blushing', 'sweating', 'smiling',
  'portrait', 'scenery', 'landscape', 'cover', 'panorama',
  'uncut', 'unfinished', 'silent_male', 'dominant_female', 'fucked_silly', 'head_rest', 'resting'
]);

const DESCRIPTOR_SUFFIXES = [
  '_background', '_horns', '_wings', '_eyes', '_rings', '_tail', '_ears', '_hair',
  '_skin', '_dress', '_shirt', '_skirt', '_socks', '_thighhighs', '_gloves', '_boots',
  '_panties', '_collar', '_bra', '_outfit', '_costume', '_pupils'
];

const NON_ARTIST_SUBSTRINGS = [
  'cum', 'penis', 'pussy', 'cock', 'balls', 'oral', 'anal', 'vaginal', 'throat', 'handjob', 'blowjob',
  'licking', 'moaning', 'breathing', 'penetration', 'fellatio', 'grool', 'worship',
  'longer_than', 'video', 'watermark', 'source', 'clothed', 'nude', 'sub', 'polish', 'pupils',
  'foreskin', 'genitals', 'soles', 'toes', 'lips', 'mouth', 'nails'
];

export function isDescriptiveTag(tag) {
  if (!tag || typeof tag !== 'string') return true;
  const t = tag.toLowerCase().trim();
  if (t.length < 3 || t.length > 35) return true;
  if (!/^[a-z0-9_]+$/.test(t)) return true;
  if (/^\d+x\d+$/.test(t) || /^\d+/.test(t)) return true;
  if (COMMON_DESCRIPTOR_WORDS.has(t)) return true;
  if (DESCRIPTOR_SUFFIXES.some(s => t.endsWith(s))) return true;
  if (t === 'pov' || t.startsWith('pov_') || t.endsWith('_pov') || t.includes('_pov_')) return true;
  if (NON_ARTIST_SUBSTRINGS.some(s => t.includes(s))) return true;
  const parts = t.split('_');
  if (parts.length > 2) return true;
  if (parts.length > 1 && parts.every(p => COMMON_DESCRIPTOR_WORDS.has(p))) return true;
  return false;
}

let saveSummaryTimeout = null;
function debouncedSaveSummary() {
  if (saveSummaryTimeout) clearTimeout(saveSummaryTimeout);
  saveSummaryTimeout = setTimeout(async () => {
    try {
      if (globalTagMap && globalTagMap.size > 0) {
        if (!fs.existsSync(CACHE_DIR)) {
          fs.mkdirSync(CACHE_DIR, { recursive: true });
        }
        const serialized = JSON.stringify(Array.from(globalTagMap.entries()));
        await fs.promises.writeFile(TAGS_SUMMARY_CACHE_FILE, serialized, 'utf8');
      }
    } catch {
      // Non-fatal cache save failure
    }
  }, 2000);
}

// In-flight deduplication and concurrency control for Rule34 tag lookups
const inflightTagLookups = new Map();
let activeTagLookups = 0;
const tagLookupQueue = [];

function acquireTagLookupSlot() {
  if (activeTagLookups < 3) {
    activeTagLookups++;
    return Promise.resolve();
  }
  return new Promise(resolve => tagLookupQueue.push(resolve));
}

function releaseTagLookupSlot() {
  activeTagLookups--;
  if (tagLookupQueue.length > 0) {
    activeTagLookups++;
    const next = tagLookupQueue.shift();
    next();
  }
}

async function fetchSingleTagType(tName, apiKey, userId, effectiveSettings) {
  if (inflightTagLookups.has(tName)) {
    return await inflightTagLookups.get(tName);
  }

  const lookupPromise = (async () => {
    await acquireTagLookupSlot();
    try {
      const url = `https://api.rule34.xxx/index.php?page=dapi&s=tag&q=index&name=${encodeURIComponent(tName)}&api_key=${encodeURIComponent(apiKey)}&user_id=${encodeURIComponent(userId)}`;
      let res = await fetchSafe(url, {
        timeout: 3500,
        settings: effectiveSettings,
        site: 'rule34'
      }).catch(() => null);

      // Handle 429 Rate Limit with a brief pause and single retry
      if (res && res.status === 429) {
        await discardResponse(res);
        await new Promise(r => setTimeout(r, 400));
        res = await fetchSafe(url, {
          timeout: 3500,
          settings: effectiveSettings,
          site: 'rule34'
        }).catch(() => null);
      }

      if (res && res.ok) {
        const text = await res.text();
        const tagElMatch = text.match(/<tag\s+([^>]+)\/?>/i);
        if (tagElMatch) {
          const attrs = tagElMatch[1];
          const typeM = attrs.match(/type="(\d+)"/i);
          const nameM = attrs.match(/name="([^"]+)"/i);
          if (typeM && nameM) {
            const typeNum = parseInt(typeM[1], 10);
            const matchedName = nameM[1].toLowerCase();
            if (globalTagMap) {
              globalTagMap.set(matchedName, typeNum);
            }
            return { name: matchedName, type: typeNum };
          }
        }
      } else if (res) {
        await discardResponse(res);
      }
      // A failed lookup is not evidence that the tag is a general tag. Caching
      // it as type 0 poisoned the dictionary for the whole process lifetime and
      // demoted real artists that the API simply failed to answer for.
      return null;
    } catch {
      return null;
    } finally {
      releaseTagLookupSlot();
      inflightTagLookups.delete(tName);
    }
  })();

  inflightTagLookups.set(tName, lookupPromise);
  return await lookupPromise;
}

/**
 * Dynamically resolves unknown tags via Rule34 tag DAPI API
 * @param {string[]} candidateTags - List of potential unknown artist/character/copyright tags
 * @param {object} settings - User / server settings
 * @returns {Promise<Map<string, number>>} Map of tagName -> tagType
 */
export async function resolveUnknownRule34Tags(candidateTags = [], settings = {}) {
  const resolved = new Map();
  if (!Array.isArray(candidateTags) || candidateTags.length === 0) {
    return resolved;
  }

  const effectiveSettings = { ...(getSettings ? getSettings() : {}), ...(settings || {}) };
  const apiKey = effectiveSettings?.rule34ApiKey;
  const userId = effectiveSettings?.rule34UserId;

  if (!apiKey || !userId) {
    return resolved;
  }

  const tagsToFetch = [];
  for (const tag of candidateTags) {
    const low = tag.toLowerCase();
    if (globalTagMap && globalTagMap.has(low)) {
      resolved.set(low, globalTagMap.get(low));
    } else {
      tagsToFetch.push(low);
    }
  }

  if (tagsToFetch.length === 0) {
    return resolved;
  }

  const tagsBatch = tagsToFetch.slice(0, 8);
  let hasNewTypes = false;

  const results = await Promise.all(
    tagsBatch.map(tName => fetchSingleTagType(tName, apiKey, userId, effectiveSettings))
  );

  for (const item of results) {
    if (item && item.name) {
      resolved.set(item.name, item.type);
      hasNewTypes = true;
    }
  }

  if (hasNewTypes) {
    debouncedSaveSummary();
  }

  return resolved;
}

async function fetchAndCacheSummary(settings = {}) {
  try {
    // Try konachan.net first (reliable/unblocked), then yande.re, then konachan.com
    let res = await fetchSafe('https://konachan.net/tag/summary.json', { timeout: 3500, settings, site: 'konachan' }).catch(() => null);
    if (!res || !res.ok) {
      if (res) await discardResponse(res);
      res = await fetchSafe('https://yande.re/tag/summary.json', { timeout: 3500, settings, site: 'yandere' }).catch(() => null);
    }
    if (!res || !res.ok) {
      if (res) await discardResponse(res);
      res = await fetchSafe('https://konachan.com/tag/summary.json', { timeout: 3500, settings, site: 'konachan' }).catch(() => null);
    }

    if (res && res.ok) {
      const json = await res.json().catch(() => null);
      if (json && typeof json.data === 'string') {
        const entries = json.data.split(' ');
        const map = new Map();

        for (const entryStr of entries) {
          if (!entryStr) continue;
          const parts = entryStr.split('`');
          const type = parseInt(parts[0], 10);
          for (let i = 1; i < parts.length; i++) {
            const tName = parts[i];
            if (tName) {
              map.set(tName.toLowerCase(), type);
            }
          }
        }

        for (const [tag, type] of Object.entries(KNOWN_EXTRA_TAGS)) {
          map.set(tag.toLowerCase(), type);
        }
        seedFavoriteAuthors(map);

        globalTagMap = map;
        lastFetchedTime = Date.now();

        // Persist to local disk so future boots/restarts load instantly (10ms)
        try {
          if (!fs.existsSync(CACHE_DIR)) {
            fs.mkdirSync(CACHE_DIR, { recursive: true });
          }
          const serialized = JSON.stringify(Array.from(map.entries()));
          await fs.promises.writeFile(TAGS_SUMMARY_CACHE_FILE, serialized, 'utf8');
        } catch (writeErr) {
          console.warn('[TagClassifier] Не удалось сохранить tags_summary.json на диск:', writeErr.message);
        }
      }
    } else if (res) {
      await discardResponse(res);
    }
  } catch (err) {
    // Non-fatal, fallback to local dictionary
  } finally {
    isLoadingMap = null;
  }
  return globalTagMap;
}

function seedFavoriteAuthors(map) {
  if (!map) return;
  try {
    for (const { items } of listFavoriteAuthorCollections()) {
      for (const a of items) {
        if (a.name) map.set(String(a.name).toLowerCase().trim(), 1);
        if (a.id) map.set(String(a.id).toLowerCase().trim(), 1);
      }
    }
  } catch {}
}

export async function loadGlobalTagSummary(settings = {}) {
  // If memory map is fresh, return it immediately
  if (globalTagMap && globalTagMap.size > 1000 && Date.now() - lastFetchedTime < CACHE_TTL_MS) {
    return globalTagMap;
  }

  // 1. First run: attempt to load from local disk cache (near-instant ~15ms, provides all 83,000+ tags on boot)
  if (!globalTagMap) {
    try {
      if (fs.existsSync(TAGS_SUMMARY_CACHE_FILE)) {
        const raw = fs.readFileSync(TAGS_SUMMARY_CACHE_FILE, 'utf8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const map = new Map(parsed);
          for (const [tag, type] of Object.entries(KNOWN_EXTRA_TAGS)) {
            map.set(tag.toLowerCase(), type);
          }
          seedFavoriteAuthors(map);
          globalTagMap = map;
          lastFetchedTime = Date.now();
        }
      }
    } catch (e) {
      console.warn('[TagClassifier] Не удалось прочитать tags_summary.json с диска:', e.message);
    }
  }

  // If memory or disk map is populated, return it immediately and refresh in background if stale
  if (globalTagMap && globalTagMap.size > 1000) {
    if (Date.now() - lastFetchedTime >= CACHE_TTL_MS && !isLoadingMap) {
      isLoadingMap = fetchAndCacheSummary(settings);
    }
    return globalTagMap;
  }

  // Otherwise, initialize fallback dictionary and await network fetch
  if (!globalTagMap) {
    globalTagMap = new Map(Object.entries(KNOWN_EXTRA_TAGS));
  }

  if (isLoadingMap) {
    return await isLoadingMap;
  }

  isLoadingMap = fetchAndCacheSummary(settings);
  return await isLoadingMap;
}

/**
 * Universal post tag classification for all Booru sites (Gelbooru, Rule34, Danbooru, Moebooru, Safebooru, Dapi, Pawchive, Rule34Video)
 * @param {string[]} rawTags - Raw tags array
 * @param {string} sourceUrl - Source link (Pixiv, Twitter, etc.)
 * @param {string} initialAuthor - Author known in advance
 * @param {object} settings - Application settings (for proxy resolution)
 * @param {boolean} allowDynamicLookup - Whether to query external tag API for unknown tags (only for single post resolve)
 * @returns {Promise<{ tagDetails: { artist: string[], copyright: string[], character: string[], general: string[], meta: string[] }, author: string }>}
 */
/**
 * Tags that can never be an author, whatever the booru says. `tagme` and its
 * siblings are meta requests to other taggers, and a site pointing at one of
 * them has not named an author at all.
 */
const NEVER_AUTHOR_TAGS = new Set([
  'tagme', 'artist_request', 'source_request', 'character_request', 'copyright_request',
  'meta_request', 'commentary', 'commentary_request', 'translation_request',
  'check_commentary', 'check_my_note', 'official_art', 'third-party_edit'
]);

export const BAD_SOURCE_TAGS = new Set([
  'bad_id', 'bad_twitter_id', 'bad_pixiv_id', 'bad_source', 'bad_link'
]);

/**
 * Decides whether a classification is trustworthy enough to skip the extra
 * upstream round trip for ground truth. An empty author is always "unsure";
 * so is an author that came from a tag the dictionary had never seen, because
 * that is exactly the case the dictionary gets wrong.
 */
export function isAuthorResolutionConfident(classified) {
  if (!classified || !classified.author) return false;
  if (classified.authorTentative || classified.authorSource === 'source-fallback') return false;
  const artistTags = classified.tagDetails?.artist || [];
  if (artistTags.length === 0) return false;
  // Every claimed artist must be either explicitly marked as creative work or
  // accompanied by assistants; a lone unknown tag is a guess, not a fact.
  const hasMarker = artistTags.some(t =>
    /_\((?:artist|creator|circle|studio|illustrator|animator|mangaka)\)$/i.test(t)
    || /^(?:artist|creator|author|draw|channel|uploader):/i.test(t)
  );
  if (hasMarker) return true;
  // A tag the source handle confirms is a real attribution.
  if (classified.authorSource === 'source' || classified.authorSource === 'ground-truth') return true;
  return false;
}

function normalizeTagKey(value) {
  return String(value || '').toLowerCase().trim().replace(/^(?:@|pixiv:)+/i, '').replace(/[\s.-]+/g, '_');
}

/**
 * Whole tokens an author value may legitimately match: the handle itself plus
 * the name and qualifier of a parenthesized form. Substring matching is
 * forbidden here; it turned `eula` into a Genshin artist because an unrelated
 * author value happened to contain those letters.
 */
function authorMatchTokens(value) {
  const tokens = new Set();
  for (const raw of String(value || '').split(',')) {
    const token = normalizeTagKey(raw);
    if (!token) continue;
    tokens.add(token);
    const paren = token.match(/^(.+?)_\(([^)]+)\)$/);
    if (paren) {
      tokens.add(paren[1]);
      tokens.add(paren[2]);
    }
    const stripped = token.replace(/_?\((?:artist|creator|circle|studio|illustrator|animator|mangaka)\)$/i, '');
    if (stripped) tokens.add(stripped);
  }
  return tokens;
}

function tagMatchTokens(value) {
  const tokens = new Set();
  const low = normalizeTagKey(value);
  if (!low) return tokens;
  tokens.add(low);
  const paren = low.match(/^(.+?)_\(([^)]+)\)$/);
  if (paren) {
    tokens.add(paren[1]);
    tokens.add(paren[2]);
  }
  return tokens;
}

export async function classifyPostTags(rawTags = [], sourceUrl = '', initialAuthor = '', settings = {}, allowDynamicLookup = false, site = '') {
  const tags = (Array.isArray(rawTags) ? rawTags : []).map(t => decodeHtmlEntities(String(t || '').trim())).filter(Boolean);
  const tagMap = await loadGlobalTagSummary(settings);

  const artist = [];
  const copyright = [];
  const character = [];
  const meta = [];
  const general = [];

  const detectedSeriesSet = new Set();

  const addUnique = (arr, val) => {
    if (val && !arr.includes(val)) arr.push(val);
  };

  // Determine potential source author handle to assist matching. The handle is
  // taken from URL structure only, so an artwork slug cannot masquerade as one.
  let sourceHandle = '';
  let sourceHandleKey = '';
  let sourceResolvedAuthor = '';
  if (sourceUrl && typeof sourceUrl === 'string') {
    const rawSrcAuthor = extractAuthorFromSource(tags, sourceUrl, '');
    if (rawSrcAuthor) {
      sourceResolvedAuthor = rawSrcAuthor;
      sourceHandle = rawSrcAuthor.replace(/^(?:@|pixiv:)+/i, '').trim().toLowerCase();
      sourceHandleKey = sourceHandle;
    }
  }

  // Ground truth from the booru that owns these tags. It takes precedence over
  // the shared Konachan dictionary, which uses a different tag vocabulary and
  // therefore reports "unknown" for most real artists of these boards.
  // Upstream tag category lookups are performed on single post views (when
  // allowDynamicLookup is enabled), or instantly read from disk/memory cache for batch feeds.
  let siteTagTypes = new Map();
  if (site) {
    if (allowDynamicLookup) {
      siteTagTypes = await resolveBooruTagTypes(site, tags, settings);
    } else {
      for (const tag of tags) {
        const low = String(tag).toLowerCase().trim();
        const cachedType = getCachedTagType(site, low);
        if (cachedType !== null) {
          siteTagTypes.set(low, cachedType);
        }
      }
    }
  }

  const isInvalidArtist = (cand) => {
    if (!cand || typeof cand !== 'string') return true;
    const lower = cand.trim().toLowerCase().replace(/^(?:@|pixiv:)+/i, '').replace(/[\s_.-]+/g, '_');
    if (!lower || lower.length < 2) return true;
    if (GENERIC_NON_ARTIST_TAGS.has(lower) || LOCATION_BY_NOUNS.has(lower) || META_KEYWORDS.has(lower)) return true;
    if (tagMap) {
      const type = tagMap.get(lower);
      if (type !== undefined && type !== 1) return true;
    }
    return false;
  };

  // Hoist per-post invariants outside the per-tag loop to avoid O(T^2) token allocation.
  const initialTokens = initialAuthor ? authorMatchTokens(initialAuthor) : null;
  let postTagTokenOwners = null;
  const hasOtherTagWithToken = (token, selfLower) => {
    if (!postTagTokenOwners) {
      postTagTokenOwners = new Map();
      for (const rawT of tags) {
        const tLow = String(rawT).toLowerCase();
        for (const tok of tagMatchTokens(rawT)) {
          const prev = postTagTokenOwners.get(tok);
          if (prev === undefined) postTagTokenOwners.set(tok, tLow);
          else if (prev !== tLow) postTagTokenOwners.set(tok, '');
        }
      }
    }
    const owner = postTagTokenOwners.get(token);
    return owner !== undefined && (owner === '' || owner !== selfLower);
  };

  for (const tag of tags) {
    if (!tag) continue;
    const originalTag = String(tag).trim();
    const lower = originalTag.toLowerCase();

    // 1. Explicit prefixes
    if (lower.startsWith('artist:') || lower.startsWith('creator:') || lower.startsWith('author:') || lower.startsWith('draw:') || lower.startsWith('channel:') || lower.startsWith('uploader:')) {
      const clean = originalTag.replace(/^(artist|creator|author|draw|channel|uploader):/i, '').trim();
      if (clean && !GENERIC_NON_ARTIST_TAGS.has(clean.toLowerCase())) {
        addUnique(artist, clean);
      }
      continue;
    }

    // by_* is only an artist if not an English preposition location tag (e.g. by_window, by_bed, by_pool)
    if (lower.startsWith('by_')) {
      const candidate = lower.slice(3).trim();
      if (!LOCATION_BY_NOUNS.has(candidate) && !GENERIC_NON_ARTIST_TAGS.has(candidate) && candidate.length > 2) {
        const clean = originalTag.slice(3).trim();
        if (tagMap && tagMap.get(candidate) === 1) {
          addUnique(artist, clean);
          continue;
        } else if (!tagMap || tagMap.get(candidate) !== 0) {
          addUnique(artist, clean);
          continue;
        }
      }
    }

    if (lower.startsWith('copyright:') || lower.startsWith('series:')) {
      const clean = originalTag.replace(/^(copyright|series):/i, '').trim();
      addUnique(copyright, clean || originalTag);
      continue;
    }

    if (lower.startsWith('character:')) {
      const clean = originalTag.replace(/^character:/i, '').trim();
      addUnique(character, clean || originalTag);
      continue;
    }

    if (lower.startsWith('meta:') || lower.startsWith('service:')) {
      const clean = originalTag.replace(/^(meta|service):/i, '').trim();
      addUnique(meta, clean || originalTag);
      continue;
    }

    // 2. Meta keywords and generic non-artist tags (e.g. no_sound, soundless, fog, nylon)
    if (META_KEYWORDS.has(lower) || META_SUFFIXES.some(s => lower.endsWith(s))) {
      addUnique(meta, originalTag);
      continue;
    }

    if (GENERIC_NON_ARTIST_TAGS.has(lower)) {
      general.push(originalTag);
      continue;
    }

    // 2.1 Specific suffixes
    if (ARTIST_SUFFIXES.some(s => lower.endsWith(s))) {
      addUnique(artist, originalTag);
      continue;
    }

    if (COPYRIGHT_SUFFIXES.some(s => lower.endsWith(s))) {
      addUnique(copyright, originalTag);
      continue;
    }

    if (CHARACTER_SUFFIXES.some(s => lower.endsWith(s))) {
      addUnique(character, originalTag);
      continue;
    }

    // 3. Common descriptor priority: words like 'smile', 'flat', 'silver', 'jewelry'
    // should remain general tags unless explicitly marked as meta keywords (e.g. censored)
    if (COMMON_DESCRIPTOR_WORDS.has(lower) && !META_KEYWORDS.has(lower)) {
      general.push(originalTag);
      continue;
    }

    // 3.1. Tag type dictionary lookup.
    // In Moebooru / Danbooru 1.x / Gelbooru summary dictionaries:
    // 0 = general, 1 = artist, 3 = copyright, 4 = character, 5 = style/meta, 6 = circle/copyright
    // The booru's own answer is authoritative and is consulted first; the shared
    // dictionary is a Moebooru-family guess and only fills the remaining gaps.
    const groundType = siteTagTypes.get(lower);
    if (groundType === TAG_TYPE.ARTIST && !GENERIC_NON_ARTIST_TAGS.has(lower) && !NEVER_AUTHOR_TAGS.has(lower)) {
      addUnique(artist, originalTag);
      continue;
    }
    if (groundType === TAG_TYPE.CHARACTER) {
      addUnique(character, originalTag);
      continue;
    }
    if (groundType === TAG_TYPE.COPYRIGHT) {
      addUnique(copyright, originalTag);
      continue;
    }
    if (groundType === TAG_TYPE.META) {
      addUnique(meta, originalTag);
      continue;
    }
    if (groundType === TAG_TYPE.GENERAL) {
      // The booru has seen this tag and calls it a plain descriptor.
      general.push(originalTag);
      continue;
    }

    const type = tagMap ? (tagMap.get(lower) ?? tagMap.get(lower.replace(/^by_/i, ''))) : undefined;

    if (type === 1 && !GENERIC_NON_ARTIST_TAGS.has(lower) && !NEVER_AUTHOR_TAGS.has(lower)) {
      addUnique(artist, originalTag);
      continue;
    } else if (type === 3 || type === 6) {
      addUnique(copyright, originalTag);
      continue;
    } else if (type === 4) {
      addUnique(character, originalTag);
      continue;
    } else if (type === 5 || META_KEYWORDS.has(lower)) {
      addUnique(meta, originalTag);
      continue;
    }

    // 3.5. Check if tag matches known initial author (only if not a known non-artist)
    if (initialAuthor && typeof initialAuthor === 'string') {
      const cleanInitial = initialAuthor.replace(/^(?:@|pixiv:)+/i, '').trim().toLowerCase().replace(/[\s_.-]+/g, '_');
      if (cleanInitial && !isInvalidArtist(cleanInitial)) {
        const cleanTagLower = lower.replace(/[\s_.-]+/g, '_');
        if (cleanTagLower === cleanInitial || cleanTagLower === `artist:${cleanInitial}`) {
          addUnique(artist, originalTag);
          continue;
        }
      }
    }

    // 4. Check if tag matches source handle (e.g. source is twitter.com/_yozo and tag is yozo_(stanky) or yozo)
    if (sourceHandle && sourceHandle.length >= 2 && !GENERIC_NON_ARTIST_TAGS.has(lower)) {
      const cleanLowerHandle = sourceHandle.replace(/^[_\s]+|[_\s]+$/g, '');
      if (cleanLowerHandle.length >= 2) {
        if (lower === cleanLowerHandle || lower.startsWith(`${cleanLowerHandle}_(`) || lower.startsWith(`${cleanLowerHandle}_`)) {
          addUnique(artist, originalTag);
          continue;
        }
      }
    }

    // 5. Universal Booru parenthesized character heuristic: name_(series) or name_(variant)
    const parenMatch = lower.match(/^(.+?)_\(([^)]+)\)$/);
    if (parenMatch) {
      const prefix = parenMatch[1].trim();
      const suffix = parenMatch[2].trim();
      const isReserved = RESERVED_PAREN_WORDS.has(suffix);
      const isVariant = CHARACTER_VARIANT_WORDS.has(suffix) || COMMON_DESCRIPTOR_WORDS.has(suffix);
      const isKnownFranchise = KNOWN_EXTRA_TAGS[suffix] === 3 || 
                               copyright.some(c => c.toLowerCase() === suffix) || 
                               (tagMap && (tagMap.get(suffix) === 3 || tagMap.get(suffix) === 6));
      const matchesPostTag = hasOtherTagWithToken(suffix, lower);

      // Distinguish social handle / artist alias in parentheses: e.g. name_(handle) or name_(twitter)
      const matchesInitialAuthor = Boolean(initialTokens && (
        initialTokens.has(prefix) ||
        initialTokens.has(suffix) ||
        initialTokens.has(lower) ||
        initialTokens.has(normalizeTagKey(originalTag))
      ));
      const isSocialHandle = /^(?:twitter|pixiv|fanbox|patreon|fantia|coconala|skeb|deviantart|artstation)$/i.test(suffix) ||
                             (/\d/.test(suffix) && /^[a-z0-9_]{3,20}$/i.test(suffix) && !isKnownFranchise && !matchesPostTag);
      // The tag must match the handle the source URL actually resolved to, as a
      // whole token. The previous check ran a substring test over the entire
      // URL, so a DeviantArt slug containing "Eula" turned the costume tag
      // `eula_(genshin_impact)` into a Genshin artist.
      const matchesSource = !!(sourceHandleKey && (
        prefix === sourceHandleKey ||
        suffix === sourceHandleKey ||
        `${prefix}_${suffix}` === sourceHandleKey
      ));

      if (matchesSource || isSocialHandle || matchesInitialAuthor) {
        // Tag is likely an artist with their handle/platform in parentheses
        addUnique(artist, originalTag);
        continue;
      }

      if (isKnownFranchise || isVariant || (!isReserved && (matchesPostTag || suffix.length > 3))) {
        addUnique(character, originalTag);
        // Only propagate suffix to copyright series if it represents a verified franchise, never a costume or descriptor
        if (!isVariant && !COMMON_DESCRIPTOR_WORDS.has(suffix) && (isKnownFranchise || COPYRIGHT_SUFFIXES.some(s => suffix.endsWith(s.replace(/^_/, ''))) || (tagMap && tagMap.get(suffix) === 3))) {
          detectedSeriesSet.add(suffix);
        }
        continue;
      }
    }

    // Default to general tag
    general.push(originalTag);
  }

  // 6. Post-pass: check if any general tags match detected series from character tags
  if (detectedSeriesSet.size > 0) {
    for (let i = general.length - 1; i >= 0; i--) {
      const gLower = general[i].toLowerCase();
      if (detectedSeriesSet.has(gLower) || KNOWN_EXTRA_TAGS[gLower] === 3) {
        addUnique(copyright, general[i]);
        general.splice(i, 1);
      }
    }
  }

  // 6.5 Dynamic tag resolution for boorus without tag types (e.g. Rule34) - only on single-post resolve
  if (allowDynamicLookup) {
    const hasMainArtist = artist.some(a => !/_?\((audio|sfx|sound|voice|va|music|voice_actor)\)$/i.test(a));
    if (!hasMainArtist && general.length > 0) {
      const candidateTags = general.filter(t => {
        const low = t.toLowerCase();
        if (tagMap && tagMap.has(low)) return false;
        if (isDescriptiveTag(low)) return false;
        if (GENERIC_NON_ARTIST_TAGS.has(low) || META_KEYWORDS.has(low)) return false;
        return true;
      });

      if (candidateTags.length > 0) {
        candidateTags.sort((a, b) => (a.includes('_') ? 1 : 0) - (b.includes('_') ? 1 : 0));
        const topCandidates = candidateTags.slice(0, 4);
        const resolved = await resolveUnknownRule34Tags(topCandidates, settings);
        if (resolved && resolved.size > 0) {
          for (let i = general.length - 1; i >= 0; i--) {
            const gLow = general[i].toLowerCase();
            const rType = resolved.get(gLow);
            if (rType !== undefined) {
              const originalTag = general[i];
              if (rType === 1 && !GENERIC_NON_ARTIST_TAGS.has(gLow)) {
                addUnique(artist, originalTag);
                general.splice(i, 1);
              } else if (rType === 3 || rType === 6) {
                addUnique(copyright, originalTag);
                general.splice(i, 1);
              } else if (rType === 4) {
                addUnique(character, originalTag);
                general.splice(i, 1);
              } else if (rType === 5 || META_KEYWORDS.has(gLow)) {
                addUnique(meta, originalTag);
                general.splice(i, 1);
              }
            }
          }
        }
      }
    }
  }

  // Sort artist array so that visual creators always come first and audio/VA contributors come last
  const ASSISTANT_ROLE_REGEX = /(?:_?\((audio|sfx|sound|voice|va|music|voice[_\s]actor|translator|typesetter|colorist|assistant)\)$|_(?:va|voice|sfx|sound|audio)$)/i;
  if (artist.length > 1) {
    artist.sort((a, b) => {
      const aAudio = ASSISTANT_ROLE_REGEX.test(a) ? 1 : 0;
      const bAudio = ASSISTANT_ROLE_REGEX.test(b) ? 1 : 0;
      return aAudio - bAudio;
    });
  }

  // 7. Author and assistants extraction and synchronization
  let author = '';
  let assistants = [];

  const validInitialAuthors = (initialAuthor && typeof initialAuthor === 'string')
    ? initialAuthor.split(',').map(a => a.trim()).filter(a => a && !isInvalidArtist(a))
    : [];

  let candidateList = [];
  let authorSource = 'tags';
  if (validInitialAuthors.length > 0) {
    candidateList = [...validInitialAuthors];
    validInitialAuthors.forEach(a => {
      const cleanA = a.replace(/^(?:@|pixiv:)+/i, '').replace(/\s+/g, '_');
      if (cleanA && !artist.includes(cleanA) && !artist.includes(a)) {
        artist.push(cleanA);
      }
    });
  } else if (artist.length > 0) {
    candidateList = artist
      .map(a => a.replace(/^(artist|creator|author|draw|channel|uploader):/i, '').replace(/^by_/i, '').trim())
      .filter(a => a && !GENERIC_NON_ARTIST_TAGS.has(a.toLowerCase()) && !LOCATION_BY_NOUNS.has(a.toLowerCase()) && !NEVER_AUTHOR_TAGS.has(a.toLowerCase()) && !isNoiseHandle(a) && !isInvalidArtist(a));
  } else if (sourceUrl) {
    const hasBadSourceTag = tags.some(t => BAD_SOURCE_TAGS.has(String(t).toLowerCase().trim()));
    if (!hasBadSourceTag) {
      const authorFromSource = sourceResolvedAuthor || extractAuthorFromSource(tags, sourceUrl, '');
      if (authorFromSource && !isNoiseHandle(authorFromSource) && !isInvalidArtist(authorFromSource)) {
        candidateList = [authorFromSource];
        authorSource = 'source-fallback';
        // Only if an actual tag on the post matches the handle, add it to artist and upgrade to verified source
        const cleanA = authorFromSource.replace(/^(?:@|pixiv:)+/i, '').replace(/\s+/g, '_').toLowerCase();
        const matchingTag = tags.find(t => {
          const tLow = String(t).toLowerCase().replace(/^(?:@|pixiv:)+/i, '').replace(/_?\((?:artist|creator|circle|studio|illustrator|animator|mangaka)\)$/i, '');
          return tLow === cleanA || tLow === `by_${cleanA}`;
        });
        if (matchingTag) {
          if (!artist.includes(matchingTag)) artist.push(matchingTag);
          authorSource = 'source';
        }
      }
    }
  }

  // Ground truth from the booru outranks a source-URL handle: the board knows
  // which of its tags is the artist even when the uploader's own link points at
  // a repost account.
  const groundArtists = artist.filter(t => siteTagTypes.get(String(t).toLowerCase()) === TAG_TYPE.ARTIST);
  if (groundArtists.length > 0 && authorSource !== 'ground-truth') {
    candidateList = [...groundArtists];
    authorSource = 'ground-truth';
  }

  if (candidateList.length > 0) {
    // Primary author is the first candidate that is not an audio/voice assistant.
    // An audio/voice/music assistant tag must never become the primary author of an artwork.
    let primaryIndex = candidateList.findIndex(c => !ASSISTANT_ROLE_REGEX.test(c));
    if (primaryIndex !== -1) {
      const rawMain = candidateList[primaryIndex];
      author = rawMain.replace(/_?\((artist|creator|circle|studio|doujin|illustrator|animator)\)$/i, '').trim();

      candidateList.forEach((c, idx) => {
        if (idx !== primaryIndex) {
          const cleanAssistant = c.trim();
          if (cleanAssistant && !assistants.includes(cleanAssistant)) {
            assistants.push(cleanAssistant);
          }
        }
      });
    } else {
      // Only assistants/music exist, no visual creator found:
      candidateList.forEach(c => {
        const cleanAssistant = c.trim();
        if (cleanAssistant && !assistants.includes(cleanAssistant)) {
          assistants.push(cleanAssistant);
        }
      });
    }
  }

  const visualArtists = [];
  const assistantTags = [];
  artist.forEach(a => {
    if (ASSISTANT_ROLE_REGEX.test(a)) {
      assistantTags.push(a);
    } else {
      visualArtists.push(a);
    }
  });

  const artistTagSet = new Set([...visualArtists, ...assistantTags].map(a => a.toLowerCase()));
  const prunedCharacter = character.filter(c => !artistTagSet.has(c.toLowerCase()));
  const prunedGeneral = general.filter(g => !artistTagSet.has(g.toLowerCase()));

  const authorTentative = authorSource === 'source-fallback';

  return {
    tagDetails: { artist: visualArtists, assistant: assistantTags, copyright, character: prunedCharacter, general: prunedGeneral, meta },
    author,
    assistants,
    authorSource,
    authorTentative
  };
}

/**
 * Separates an author string or artist tag array into primary author and assistants
 * @param {string|string[]} rawAuthor 
 * @param {string[]} artistTags 
 * @returns {{ author: string, assistants: string[] }}
 */
export function separateAuthorAndAssistants(rawAuthor = '', artistTags = []) {
  const ASSISTANT_ROLE_REGEX = /(?:_?\((audio|sfx|sound|voice|va|music|voice[_\s]actor|translator|typesetter|colorist|assistant)\)$|_(?:va|voice|sfx|sound|audio)$)/i;
  let candidates = [];

  if (Array.isArray(rawAuthor)) {
    candidates = rawAuthor.map(s => String(s || '').trim()).filter(Boolean);
  } else if (typeof rawAuthor === 'string' && rawAuthor.trim()) {
    candidates = rawAuthor.split(',').map(s => s.trim()).filter(Boolean);
  }

  if (candidates.length === 0 && Array.isArray(artistTags) && artistTags.length > 0) {
    candidates = [...artistTags];
  }

  if (candidates.length === 0) {
    return { author: '', assistants: [] };
  }

  let primaryIndex = candidates.findIndex(c => !ASSISTANT_ROLE_REGEX.test(c));
  if (primaryIndex === -1) primaryIndex = 0;

  const mainAuthor = candidates[primaryIndex]
    .replace(/^(artist|creator|author|draw|channel|uploader):/i, '')
    .replace(/^by_/i, '')
    .replace(/^@/, '')
    .replace(/^pixiv:/i, '')
    .replace(/_?\((artist|creator|circle|studio|doujin|illustrator|animator)\)$/i, '')
    .replace(/_\(([^)]+)\)$/, ' ($1)')
    .trim();

  const assistants = [];
  const fromTagList = !rawAuthor || (Array.isArray(rawAuthor) && rawAuthor.length === 0);
  candidates.forEach((c, idx) => {
    if (idx !== primaryIndex) {
      if (fromTagList && !ASSISTANT_ROLE_REGEX.test(c)) {
        return;
      }
      const clean = c
        .replace(/^(artist|creator|author|draw|channel|uploader):/i, '')
        .replace(/^by_/i, '')
        .replace(/^@/, '')
        .replace(/^pixiv:/i, '')
        .replace(/_\(([^)]+)\)$/, ' ($1)')
        .trim();
      if (clean && !assistants.includes(clean)) {
        assistants.push(clean);
      }
    }
  });

  return { author: mainAuthor, assistants };
}

/**
 * Returns the tag category ('artist', 'copyright', 'character', 'meta', 'general') for a single tag
 * @param {string} tag
 * @param {Map<string, number>|null} tagMap
 * @returns {string}
 */
export function getTagCategory(tag, tagMap) {
  if (!tag) return 'general';
  const rawLower = String(tag).toLowerCase().trim();
  const underscore = rawLower.replace(/[\s_.-]+/g, '_');
  const hyphen = rawLower.replace(/[\s_.-]+/g, '-');

  if ((COMMON_DESCRIPTOR_WORDS.has(rawLower) || COMMON_DESCRIPTOR_WORDS.has(underscore)) && !META_KEYWORDS.has(rawLower) && !META_KEYWORDS.has(underscore)) {
    return 'general';
  }

  const type = tagMap ? (
    tagMap.get(rawLower) ??
    tagMap.get(underscore) ??
    tagMap.get(hyphen) ??
    tagMap.get(rawLower.replace(/^by_/i, '')) ??
    tagMap.get(underscore.replace(/^by_/i, ''))
  ) : undefined;

  if (type === 1 && !GENERIC_NON_ARTIST_TAGS.has(rawLower) && !GENERIC_NON_ARTIST_TAGS.has(underscore)) return 'artist';
  if (type === 3 || type === 6) return 'copyright';
  if (type === 4) return 'character';
  if (type === 5 || META_KEYWORDS.has(rawLower) || META_KEYWORDS.has(underscore)) return 'meta';

  if (CHARACTER_VARIANT_WORDS.has(rawLower) || CHARACTER_VARIANT_WORDS.has(underscore)) return 'general';
  if (COPYRIGHT_SUFFIXES.some(s => underscore.endsWith(s.replace(/^_/, '')))) return 'copyright';

  const parenMatch = rawLower.match(/^(.+?)_\(([^)]+)\)$/) || rawLower.match(/^(.+?)\s*\(([^)]+)\)$/);
  if (parenMatch) {
    const suffix = parenMatch[2].trim();
    const suffixUnder = suffix.replace(/[\s_.-]+/g, '_');
    if (CHARACTER_VARIANT_WORDS.has(suffix) || CHARACTER_VARIANT_WORDS.has(suffixUnder) || COMMON_DESCRIPTOR_WORDS.has(suffix) || COMMON_DESCRIPTOR_WORDS.has(suffixUnder)) return 'character';
    if (tagMap && (tagMap.get(suffix) === 3 || tagMap.get(suffix) === 6 || tagMap.get(suffixUnder) === 3 || tagMap.get(suffixUnder) === 6)) return 'character';
    return 'character';
  }
  return 'general';
}

