import { 
  CURVY_INCLUDE_TAGS, 
  CURVY_EXCLUDE_TAGS, 
  PETITE_INCLUDE_TAGS, 
  PETITE_EXCLUDE_TAGS,
  FURRY_TAGS,
  PREGNANT_TAGS,
  LGBT_TAGS
} from '../config/constants.js';
import { safeJsonParse, fetchSafe, resolvePreviewUrl, discardResponse } from '../utils/network.js';
import { checkIsAi, checkMediaTypes, isPostMatchingFilters, adaptTagsForSite, hasUserPositiveConstraint } from '../utils/tagHelpers.js';
import { getRuntimeCpuProfile } from '../config/runtimeProfile.js';
import { appendRatingTag } from '../utils/searchCompat.js';
import { extractSeriesKey } from '../utils/albumHelper.js';
import { separateAuthorAndAssistants } from '../utils/tagClassifier.js';
import { logInfo, logError } from '../utils/logger.js';
import { getDanbooruQueryTagCap, isFreeDanbooruMetatag } from '../services/danbooruTagLimitService.js';

export async function fetchDanbooru(params, aiTagsList, settings) {
  const { tags = '', page = 1, limit = 40, category = '', ratingFilter = 'all', typeFilter = 'all', ageFilter = 'all' } = params;
  const adaptedTags = adaptTagsForSite('danbooru', tags, ageFilter, typeFilter, settings);
  const userTagList = adaptedTags.trim().split(/\s+/).filter(Boolean);
  const queryTags = [];

  // Danbooru charges 2 tags for anonymous callers, 3 for members and nothing
  // from Gold upward. Metatags in PostQuery::UNLIMITED_METATAGS (rating, score,
  // id, date, parent, ...) are free; `order:` is not, so a sort directive costs
  // a slot. Going over budget is a 422 and an empty gallery, which is why user
  // tags are placed before every optional term.
  const tagBudget = getDanbooruQueryTagCap(settings);
  let paidTagsUsed = 0;
  let tagsDropped = false;

  const addTag = (rawToken) => {
    const token = String(rawToken || '').trim();
    if (!token) return false;
    if (isFreeDanbooruMetatag(token)) {
      queryTags.push(token);
      return true;
    }
    if (paidTagsUsed >= tagBudget) {
      tagsDropped = true;
      return false;
    }
    paidTagsUsed++;
    queryTags.push(token);
    return true;
  };

  const prioritizeUserTags = settings?.prioritizeUserTags === true;
  const deepFetchPagesSetting = settings?.deepFetchPages ? parseInt(settings.deepFetchPages, 10) : 2;

  // When manual tags take priority, add them first
  if (prioritizeUserTags) {
    for (const t of userTagList) addTag(t);
  }

  // Priority: video/sound
  if (typeFilter === 'audio' || typeFilter === 'sound') {
    addTag('sound');
  } else if (typeFilter === 'video') {
    addTag('animated');
  }

  // When manual tags are not prioritized, add them after the media filter
  if (!prioritizeUserTags) {
    for (const t of userTagList) addTag(t);
  }

  // Priority: sorting. A sort directive costs a tag slot on Danbooru (`order:`
  // is not in UNLIMITED_METATAGS), but it is still cheaper than a wrong query:
  // when the budget is already spent, the sort term is the one that gets cut,
  // because the user's own tags matter more than the ordering.
  const customDanbooruTag = settings?.siteSortTags?.danbooru?.[category];
  if (customDanbooruTag) {
    customDanbooruTag.split(/\s+/).forEach(t => addTag(t));
  } else if (category === 'top') {
    addTag('order:score');
    if (userTagList.length === 0) addTag('score:>100');
  } else if (category === 'views') {
    addTag('order:favcount');
    if (userTagList.length === 0) addTag('favcount:>100');
  } else if (category === 'hot' || category === 'popular' || category === 'recommended') {
    addTag('order:rank');
  } else if (category === 'random') {
    addTag('order:random');
  } else if (category === 'new' && settings?.siteSortTags?.danbooru?.new) {
    settings.siteSortTags.danbooru.new.split(/\s+/).forEach(t => addTag(t));
  }

  // Priority: rating. The local matcher below enforces the rating too, but the
  // remote tag narrows the result set. `rating:` is a free metatag, so it is
  // added whenever the query does not already constrain ratings.
  if (!queryTags.some(t => /^[-~]?rating:/.test(t))) {
    const ratedQuery = appendRatingTag('', ratingFilter, 'danbooru');
    if (ratedQuery) ratedQuery.split(/\s+/).forEach(t => addTag(t));
  }

  const targetLimit = parseInt(params.limit, 10) || 40;
  const negativeTokens = (adaptedTags || '')
    .split(/\s+/)
    .filter(t => t.startsWith('-') && t.length > 1)
    .map(t => t.substring(1).toLowerCase().replace(/_/g, ' '));
  const hasUserPositiveTags = hasUserPositiveConstraint(adaptedTags);

  const filterCriteria = {
    typeFilter: params.typeFilter || 'all',
    ageFilter: params.ageFilter || 'all',
    aiFilter: params.aiFilter || 'no-ai',
    ratingFilter: params.ratingFilter || 'all',
    hideFurry: params.hideFurry || settings?.hideFurry,
    hidePregnant: params.hidePregnant || settings?.hidePregnant,
    hideLgbt: params.hideLgbt || settings?.hideLgbt,
    blacklist: settings?.blacklist || [],
    negativeTokens,
    activeCurvyTags: (Array.isArray(settings?.curvyTags) && settings.curvyTags.length > 0) ? settings.curvyTags : CURVY_INCLUDE_TAGS,
    activePetiteTags: (Array.isArray(settings?.petiteTags) && settings.petiteTags.length > 0) ? settings.petiteTags : PETITE_INCLUDE_TAGS,
    activeFurryTags: (Array.isArray(settings?.furryTags) && settings.furryTags.length > 0) ? settings.furryTags : FURRY_TAGS,
    activePregnantTags: (Array.isArray(settings?.pregnantTags) && settings.pregnantTags.length > 0) ? settings.pregnantTags : PREGNANT_TAGS,
    activeLgbtTags: (Array.isArray(settings?.lgbtTags) && settings.lgbtTags.length > 0) ? settings.lgbtTags : LGBT_TAGS,
    hasUserPositiveTags
  };

  // Deep fetch exists to backfill posts that the remote query could not express:
  // either the local matcher has to narrow a broader query, or tags were left
  // out because the account ran out of budget.
  const mediaFilterToken = (typeFilter === 'audio' || typeFilter === 'sound' || typeFilter === 'video') ? 1 : 0;
  const isTagsDropped = tagsDropped || userTagList.length + mediaFilterToken > tagBudget;
  const shouldDeepFetch = isTagsDropped || deepFetchPagesSetting > 1;
  const fetchLimit = isTagsDropped ? 200 : Math.min(limit || 100, 200);

  const finalTags = queryTags.join(' ');
  let allData = [];

  logInfo('Danbooru', `Поиск в API: tags="${finalTags}", deepFetch=${shouldDeepFetch ? deepFetchPagesSetting + ' стр.' : 'выкл'}, userPriority=${prioritizeUserTags}`);

  // Fallback queries (source:*author*, order:rank) run against a different query,
  // so their results must not be checked against the original user tags
  let skipUserTagCheck = false;

  const isPostMatch = (item) => {
    if (!item || typeof item !== 'object') return false;
    if (item.is_banned) return false;
    const rawTags = (item.tag_string || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (userTagList.length > 0 && !skipUserTagCheck) {
      const hasAll = userTagList.every(t => {
        const clean = t.toLowerCase();
        if (clean.startsWith('-')) return !rawTags.includes(clean.slice(1));
        // Meta/wildcard/OR syntax never appears verbatim in tag_string - let the API decide
        if (clean.includes(':') || clean.includes('~') || clean.includes('*')) return true;
        return rawTags.includes(clean);
      });
      if (!hasAll) return false;
    }
    if (typeFilter === 'video' || typeFilter === 'audio' || typeFilter === 'sound') {
      const variants = item.media_asset?.variants || [];
      const hasVideoVariant = variants.some(v => v.file_ext === 'mp4' || v.file_ext === 'webm' || v.url?.includes('.mp4') || v.url?.includes('.webm'));
      const isVidExt = item.file_ext === 'mp4' || item.file_ext === 'webm' || item.file_ext === 'zip' || (item.file_url && (item.file_url.endsWith('.mp4') || item.file_url.endsWith('.webm')));
      const isAnimTag = rawTags.includes('animated') || rawTags.includes('video') || rawTags.includes('ugoira');
      if (!hasVideoVariant && !isVidExt && !isAnimTag) return false;
    } else if (typeFilter === 'image') {
      const variants = item.media_asset?.variants || [];
      const hasVideoVariant = variants.some(v => v.file_ext === 'mp4' || v.file_ext === 'webm' || v.url?.includes('.mp4') || v.url?.includes('.webm'));
      const isVidExt = item.file_ext === 'mp4' || item.file_ext === 'webm' || (item.file_url && (item.file_url.endsWith('.mp4') || item.file_url.endsWith('.webm')));
      const isAnimTag = rawTags.includes('animated') || rawTags.includes('video') || rawTags.includes('ugoira') || rawTags.includes('webm');
      if (hasVideoVariant || isVidExt || isAnimTag || item.file_ext === 'gif' || item.file_ext === 'mp4' || item.file_ext === 'webm') return false;
    }
    if (ratingFilter === 'nsfw') {
      const r = (item.rating || '').toLowerCase();
      if (r !== 'e' && r !== 'explicit' && r !== '?') return false;
    } else if (ratingFilter === 'questionable' || ratingFilter === '16+') {
      const r = (item.rating || '').toLowerCase();
      if (r !== 'q' && r !== 'questionable' && r !== 'sensitive' && r !== 's') return false;
    } else if (ratingFilter === 'sfw') {
      const r = (item.rating || '').toLowerCase();
      if (r !== 'g' && r !== 'general') return false;
    }
    const activeCurvy = (Array.isArray(settings?.curvyTags) && settings.curvyTags.length > 0) ? settings.curvyTags : CURVY_INCLUDE_TAGS;
    const activePetite = (Array.isArray(settings?.petiteTags) && settings.petiteTags.length > 0) ? settings.petiteTags : PETITE_INCLUDE_TAGS;

    if (params.ageFilter === 'adult') {
      if (CURVY_EXCLUDE_TAGS.some(t => rawTags.includes(t))) return false;
      if (!hasUserPositiveTags && !activeCurvy.some(t => rawTags.includes(t))) return false;
    } else if (params.ageFilter === 'young') {
      if (PETITE_EXCLUDE_TAGS.some(t => rawTags.includes(t))) return false;
      if (!hasUserPositiveTags && !activePetite.some(t => rawTags.includes(t))) return false;
    }
    if (filterCriteria.aiFilter === 'no-ai') {
      const isAi = checkIsAi(rawTags, aiTagsList) || (item.tag_string_meta && item.tag_string_meta.includes('ai_generated'));
      if (isAi) return false;
    } else if (filterCriteria.aiFilter === 'only-ai') {
      const isAi = checkIsAi(rawTags, aiTagsList) || (item.tag_string_meta && item.tag_string_meta.includes('ai_generated'));
      if (!isAi) return false;
    }
    if (Array.isArray(filterCriteria.blacklist) && filterCriteria.blacklist.length > 0) {
      if (filterCriteria.blacklist.some(b => rawTags.includes(b.toLowerCase().replace(/\s+/g, '_')))) return false;
    }
    return true;
  };

  if (shouldDeepFetch) {
    const minDesiredPosts = Math.min(limit || 100, 200);
    const maxIterations = Math.min(getRuntimeCpuProfile().maxDeepFetchPages, Math.max(1, deepFetchPagesSetting));
    let currentCursor = '';
    let matchedCount = 0;
    
    if (page > 1) {
      currentCursor = `page=${page}`;
    }

    const authParam = (settings?.danbooruLogin && settings?.danbooruApiKey)
      ? `&login=${encodeURIComponent(settings.danbooruLogin)}&api_key=${encodeURIComponent(settings.danbooruApiKey)}`
      : '';

    for (let i = 0; i < maxIterations; i++) {
      let pageParam = currentCursor || `page=${page + i}`;
      const url = `https://danbooru.donmai.us/posts.json?tags=${encodeURIComponent(finalTags)}&limit=${fetchLimit}${pageParam ? '&' + pageParam : ''}${authParam}`;
      
      let data = null;
      for (let retry = 0; retry < 2; retry++) {
        try {
          if (i > 0 || retry > 0) await new Promise(r => setTimeout(r, 150));
          const res = await fetchSafe(url, { settings, site: 'danbooru' });
          if (!res.ok) {
            await discardResponse(res);
            if (res.status === 429) {
              await new Promise(r => setTimeout(r, 600));
              continue;
            }
            break;
          }
          const text = await res.text();
          const parsed = safeJsonParse(text, null);
          if (Array.isArray(parsed)) {
            data = parsed.filter(item => item && typeof item === 'object');
            break;
          }
        } catch (err) {
          if (retry === 0) {
            await new Promise(r => setTimeout(r, 300));
            continue;
          }
          logError('Danbooru', `Ошибка курсорного поиска на шаге ${i + 1}`, err);
          break;
        }
      }

      if (!data || data.length === 0) break;
      allData.push(...data);
      
      for (const item of data) {
        if (isPostMatch(item)) matchedCount++;
      }

      const isCustomOrder = finalTags.includes('order:score') || finalTags.includes('order:favcount') || finalTags.includes('order:rank');
      const ids = data.map(d => d?.id).filter(id => typeof id === 'number');
      if (ids.length > 0 && !isCustomOrder) {
        const minId = Math.min(...ids);
        currentCursor = `page=b${minId}`;
      } else if (isCustomOrder) {
        const nextPg = page + (i + 1);
        currentCursor = `page=${nextPg}`;
      } else {
        break;
      }

      if (matchedCount >= minDesiredPosts) {
        if (!isCustomOrder || i >= 1) {
          break;
        }
      }

      if (data.length < fetchLimit) {
        break;
      }
    }
  } else {
    const authParam = (settings?.danbooruLogin && settings?.danbooruApiKey)
      ? `&login=${encodeURIComponent(settings.danbooruLogin)}&api_key=${encodeURIComponent(settings.danbooruApiKey)}`
      : '';
    const url = `https://danbooru.donmai.us/posts.json?tags=${encodeURIComponent(finalTags)}&page=${page}&limit=${fetchLimit}${authParam}`;
    try {
      const res = await fetchSafe(url, { settings, site: 'danbooru' });
      if (res.ok) {
        const text = await res.text();
        const data = safeJsonParse(text, null);
        if (Array.isArray(data)) allData = data.filter(item => item && typeof item === 'object');
      } else {
        logError('Danbooru', `API статус: ${res.status}`);
        await discardResponse(res);
      }
    } catch (err) {
      logError('Danbooru', 'Ошибка стандартного fetch', err);
    }
  }

  if (allData.length === 0 && userTagList.length === 1 && !userTagList[0].includes(':') && userTagList[0].startsWith('@')) {
    const rawTag = userTagList[0].replace(/^@/, '');
    const sourceQuery = `source:*${rawTag}*`;
    logInfo('Danbooru', `Прямой тег не вернул результатов, пробуем поиск по автору в источнике: tags="${sourceQuery}"`);
    try {
      const authParam = (settings?.danbooruLogin && settings?.danbooruApiKey)
        ? `&login=${encodeURIComponent(settings.danbooruLogin)}&api_key=${encodeURIComponent(settings.danbooruApiKey)}`
        : '';
      const fallbackUrl = `https://danbooru.donmai.us/posts.json?tags=${encodeURIComponent(sourceQuery)}&limit=${fetchLimit}${authParam}`;
      const res = await fetchSafe(fallbackUrl, { settings, site: 'danbooru' });
      if (res.ok) {
        const text = await res.text();
        const data = safeJsonParse(text, null);
        if (Array.isArray(data) && data.length > 0) {
          const lowerRaw = rawTag.toLowerCase();
          const filteredBySource = data.filter(item => {
            if (!item || typeof item !== 'object') return false;
            const src = String(item?.source || '').toLowerCase();
            if (!src) return false;
            return src.includes(`/${lowerRaw}`) || src.includes(`@${lowerRaw}`) || src.includes(`=${lowerRaw}`);
          });
          if (filteredBySource.length > 0) {
            skipUserTagCheck = true;
            allData = filteredBySource;
          }
        }
      } else {
        await discardResponse(res);
      }
    } catch (e) {}
  }

  // General reliable fallback for Danbooru on API failure/timeout
  if (allData.length === 0 && userTagList.length === 0) {
    try {
      const authParam = (settings?.danbooruLogin && settings?.danbooruApiKey)
        ? `&login=${encodeURIComponent(settings.danbooruLogin)}&api_key=${encodeURIComponent(settings.danbooruApiKey)}`
        : '';
      const fallbackUrl = `https://danbooru.donmai.us/posts.json?tags=order:rank&limit=${fetchLimit}${authParam}`;
      const res = await fetchSafe(fallbackUrl, { settings, site: 'danbooru' });
      if (res.ok) {
        const text = await res.text();
        const data = safeJsonParse(text, null);
        if (Array.isArray(data) && data.length > 0) {
          allData = data.filter(item => item && typeof item === 'object');
        }
      } else {
        await discardResponse(res);
      }
    } catch (e) {}
  }

  logInfo('Danbooru', `Получено из API: ${allData.length} постов до локальной фильтрации`);

  const validItems = allData.filter(item => {
    if (!item || typeof item !== 'object') return false;
    if (item.is_banned) return false;
    const variants = item.media_asset?.variants || [];
    const hasMedia = !!(item.file_url || item.large_file_url || item.preview_file_url || variants.length > 0);
    return hasMedia;
  });

  // Shaping posts is expensive (tag splits, variant scans); drop items that fail
  // the cheap checks first. isPostMatch is a subset of the route-level filtering,
  // so pre-filtering with it cannot change the final result set.
  const shaped = validItems.filter(isPostMatch).map(item => {
    const rawTags = (item.tag_string || '').split(' ').filter(Boolean);
    const variants = item.media_asset?.variants || [];
    
    const mp4_720p = variants.find(v => (v.type === '720p' || v.type === 'sample') && (v.file_ext === 'mp4' || v.url?.includes('.mp4')));
    const mp4_orig = variants.find(v => v.type === 'original' && (v.file_ext === 'mp4' || v.url?.includes('.mp4')));
    const webm_var = variants.find(v => (v.type === 'sample' || v.file_ext === 'webm') && (v.file_ext === 'webm' || v.url?.includes('.webm')));
    const any_video = mp4_720p || mp4_orig || webm_var || variants.find(v => v.file_ext === 'mp4' || v.file_ext === 'webm');

    let fileUrl = item.file_url || item.large_file_url || item.preview_file_url || '';
    let sampleUrl = item.large_file_url || item.file_url || '';

    if (any_video && any_video.url) {
      sampleUrl = mp4_720p?.url || webm_var?.url || any_video.url;
      fileUrl = mp4_orig?.url || any_video.url || fileUrl;
    }

    const { isVideo: checkVideo, isGif, hasSound: checkSound, fileExt: detectedExt } = checkMediaTypes(fileUrl, item.file_ext, rawTags);
    const hasPlayableVideo = (fileUrl.endsWith('.mp4') || fileUrl.endsWith('.webm') || sampleUrl.endsWith('.mp4') || sampleUrl.endsWith('.webm') || !!any_video);
    const isVideo = (checkVideo || hasPlayableVideo) && (!fileUrl.endsWith('.zip') || !!any_video);
    const hasSound = isVideo && (checkSound || rawTags.includes('sound') || rawTags.includes('audio') || variants.some(v => v.has_sound || v.audio));
    
    const findImgVariant = (types) => variants.find(v => types.includes(v.type) && (v.file_ext === 'jpg' || v.file_ext === 'webp' || v.file_ext === 'png' || (v.url && /\.(jpg|jpeg|webp|png)($|\?)/i.test(v.url))));
    const thumb180 = findImgVariant(['180x180'])?.url || item.preview_file_url || sampleUrl || fileUrl || '';
    const thumb360 = findImgVariant(['360x360'])?.url || findImgVariant(['sample'])?.url || item.large_file_url || sampleUrl || item.preview_file_url || fileUrl || '';
    const thumb720 = findImgVariant(['720x720'])?.url || findImgVariant(['sample'])?.url || item.large_file_url || sampleUrl || fileUrl || item.preview_file_url || '';
    const thumbSample = findImgVariant(['sample'])?.url || item.large_file_url || sampleUrl || '';
    const thumbOriginal = (!isVideo && (findImgVariant(['original'])?.url || item.file_url || fileUrl)) || '';
    const previewUrl = resolvePreviewUrl(thumb180 || item.preview_file_url, fileUrl, sampleUrl, isVideo);
    const isAi = checkIsAi(rawTags, aiTagsList) || (item.tag_string_meta && item.tag_string_meta.includes('ai_generated'));
    const artistTags = (item.tag_string_artist || '').split(' ').filter(Boolean);
    const { author, assistants } = separateAuthorAndAssistants('', artistTags);
    const ASSISTANT_ROLE_REGEX = /_?\((audio|sfx|sound|voice|va|music|voice[_\s]actor|translator|typesetter|colorist|assistant)\)$/i;
    const visualArtistTags = artistTags.filter(t => !ASSISTANT_ROLE_REGEX.test(t));
    const assistantArtistTags = artistTags.filter(t => ASSISTANT_ROLE_REGEX.test(t));

    const duration = item.media_asset?.duration || any_video?.duration || 0;
    let durationText = '';
    if (duration > 0) {
      const mins = Math.floor(duration / 60);
      const secs = Math.floor(duration % 60);
      durationText = `${mins}:${secs < 10 ? '0' : ''}${secs}`;
    }

    const seriesKey = extractSeriesKey({
      source: item.source || '',
      parentId: item.parent_id,
      hasChildren: Boolean(item.has_children || item.has_active_children),
      originalId: String(item.id),
      pixiv_id: item.pixiv_id,
      pool_id: item.pool_id,
      pools: item.pools,
      tags: rawTags
    }, 'danbooru');

    return {
      id: `danbooru_${item.id}`,
      originalId: String(item.id),
      site: 'danbooru',
      siteName: 'Danbooru',
      previewUrl,
      thumb180,
      thumb360,
      thumb720,
      thumbSample,
      thumbOriginal,
      sampleUrl,
      fileUrl,
      fileExt: isVideo ? (any_video?.file_ext || 'mp4') : detectedExt,
      isVideo,
      isGif,
      hasSound,
      duration,
      durationText,
      author,
      assistants: assistants || [],
      tags: rawTags,
      tagDetails: {
        artist: visualArtistTags,
        assistant: assistantArtistTags,
        character: (item.tag_string_character || '').split(' ').filter(Boolean),
        copyright: (item.tag_string_copyright || '').split(' ').filter(Boolean),
        general: (item.tag_string_general || '').split(' ').filter(Boolean),
        meta: (item.tag_string_meta || '').split(' ').filter(Boolean)
      },
      score: item.score || 0,
      favCount: item.fav_count || 0,
      rating: item.rating || 'g',
      width: item.image_width || 0,
      height: item.image_height || 0,
      source: item.source || '',
      postUrl: `https://danbooru.donmai.us/posts/${item.id}`,
      parentId: item.parent_id || null,
      hasChildren: Boolean(item.has_children || item.has_active_children),
      poolId: item.pool_id || null,
      seriesKey,
      createdAt: item.created_at || '',
      isAi
    };
  }).filter(p => (p.fileUrl || p.sampleUrl || p.previewUrl) && isPostMatchingFilters(p, filterCriteria));

  return shaped.slice(0, targetLimit);
}

export async function fetchDanbooruPostById(id, aiTagsList = [], settings = {}, fallbackTags = []) {
  const cleanId = String(id || '').replace(/^danbooru_/, '').split('_')[0].trim();
  if (!cleanId) return null;

  try {
    const authParam = (settings?.danbooruLogin && settings?.danbooruApiKey)
      ? `?login=${encodeURIComponent(settings.danbooruLogin)}&api_key=${encodeURIComponent(settings.danbooruApiKey)}`
      : '';
    const url = `https://danbooru.donmai.us/posts/${cleanId}.json${authParam}`;
    const res = await fetchSafe(url, { settings, site: 'danbooru' });
    if (!res.ok) {
      await discardResponse(res);
      return null;
    }

    const text = await res.text();
    const item = safeJsonParse(text, null);
    if (!item || typeof item !== 'object' || item.is_banned) return null;

    const rawTags = (item.tag_string || '').split(' ').filter(Boolean);
    const variants = item.media_asset?.variants || [];
    const mp4_720p = variants.find(v => (v.type === '720p' || v.type === 'sample') && (v.file_ext === 'mp4' || v.url?.includes('.mp4')));
    const mp4_orig = variants.find(v => v.type === 'original' && (v.file_ext === 'mp4' || v.url?.includes('.mp4')));
    const webm_var = variants.find(v => (v.type === 'sample' || v.file_ext === 'webm') && (v.file_ext === 'webm' || v.url?.includes('.webm')));
    const any_video = mp4_720p || mp4_orig || webm_var || variants.find(v => v.file_ext === 'mp4' || v.file_ext === 'webm');

    let fileUrl = item.file_url || item.large_file_url || item.preview_file_url || '';
    let sampleUrl = item.large_file_url || item.file_url || '';

    if (any_video && any_video.url) {
      sampleUrl = mp4_720p?.url || webm_var?.url || any_video.url;
      fileUrl = mp4_orig?.url || any_video.url || fileUrl;
    }

    const { isVideo: checkVideo, isGif, hasSound: checkSound, fileExt: detectedExt } = checkMediaTypes(fileUrl, item.file_ext, rawTags);
    const hasPlayableVideo = (fileUrl.endsWith('.mp4') || fileUrl.endsWith('.webm') || sampleUrl.endsWith('.mp4') || sampleUrl.endsWith('.webm') || !!any_video);
    const isVideo = (checkVideo || hasPlayableVideo) && (!fileUrl.endsWith('.zip') || !!any_video);
    const hasSound = isVideo && (checkSound || rawTags.includes('sound') || rawTags.includes('audio') || variants.some(v => v.has_sound || v.audio));

    const findImgVariant = (types) => variants.find(v => types.includes(v.type) && (v.file_ext === 'jpg' || v.file_ext === 'webp' || v.file_ext === 'png' || (v.url && /\.(jpg|jpeg|webp|png)($|\?)/i.test(v.url))));
    const thumb180 = findImgVariant(['180x180'])?.url || item.preview_file_url || sampleUrl || fileUrl || '';
    const thumb360 = findImgVariant(['360x360'])?.url || findImgVariant(['sample'])?.url || item.large_file_url || sampleUrl || item.preview_file_url || fileUrl || '';
    const thumb720 = findImgVariant(['720x720'])?.url || findImgVariant(['sample'])?.url || item.large_file_url || sampleUrl || fileUrl || item.preview_file_url || '';
    const thumbSample = findImgVariant(['sample'])?.url || item.large_file_url || sampleUrl || '';
    const thumbOriginal = (!isVideo && (findImgVariant(['original'])?.url || item.file_url || fileUrl)) || '';
    const previewUrl = resolvePreviewUrl(thumb180 || item.preview_file_url, fileUrl, sampleUrl, isVideo);

    const isAi = checkIsAi(rawTags, aiTagsList) || (item.tag_string_meta && item.tag_string_meta.includes('ai_generated'));
    const artistTags = (item.tag_string_artist || '').split(' ').filter(Boolean);
    const { author, assistants } = separateAuthorAndAssistants('', artistTags);
    const ASSISTANT_ROLE_REGEX = /_?\((audio|sfx|sound|voice|va|music|voice[_\s]actor|translator|typesetter|colorist|assistant)\)$/i;
    const visualArtistTags = artistTags.filter(t => !ASSISTANT_ROLE_REGEX.test(t));
    const assistantArtistTags = artistTags.filter(t => ASSISTANT_ROLE_REGEX.test(t));

    const duration = item.media_asset?.duration || any_video?.duration || 0;
    let durationText = '';
    if (duration > 0) {
      const mins = Math.floor(duration / 60);
      const secs = Math.floor(duration % 60);
      durationText = `${mins}:${secs < 10 ? '0' : ''}${secs}`;
    }

    const seriesKey = extractSeriesKey({
      source: item.source || '',
      parentId: item.parent_id,
      hasChildren: Boolean(item.has_children || item.has_active_children),
      originalId: String(item.id),
      pixiv_id: item.pixiv_id,
      pool_id: item.pool_id,
      pools: item.pools,
      tags: rawTags
    }, 'danbooru');

    return {
      id: `danbooru_${item.id}`,
      originalId: String(item.id),
      site: 'danbooru',
      siteName: 'Danbooru',
      previewUrl,
      thumb180,
      thumb360,
      thumb720,
      thumbSample,
      thumbOriginal,
      sampleUrl,
      fileUrl,
      fileExt: isVideo ? (any_video?.file_ext || 'mp4') : detectedExt,
      isVideo,
      isGif,
      hasSound,
      duration,
      durationText,
      author,
      assistants: assistants || [],
      tags: rawTags,
      tagDetails: {
        artist: visualArtistTags,
        assistant: assistantArtistTags,
        character: (item.tag_string_character || '').split(' ').filter(Boolean),
        copyright: (item.tag_string_copyright || '').split(' ').filter(Boolean),
        general: (item.tag_string_general || '').split(' ').filter(Boolean),
        meta: (item.tag_string_meta || '').split(' ').filter(Boolean)
      },
      score: item.score || 0,
      favCount: item.fav_count || 0,
      rating: item.rating || 'g',
      width: item.image_width || 0,
      height: item.image_height || 0,
      source: item.source || '',
      postUrl: `https://danbooru.donmai.us/posts/${item.id}`,
      parentId: item.parent_id || null,
      hasChildren: Boolean(item.has_children || item.has_active_children),
      poolId: item.pool_id || null,
      seriesKey,
      createdAt: item.created_at || '',
      isAi
    };
  } catch (err) {
    logError('Danbooru Resolve', `Ошибка разрешения поста danbooru id:${cleanId}`, err);
    return null;
  }
}

