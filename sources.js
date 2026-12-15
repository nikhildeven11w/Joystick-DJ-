// All music-source logic lives here. If YouTube/SoundCloud streaming ever breaks,
// this is the only file you need to change (resolve + getStream).
const play = require('play-dl');

const MAX_PLAYLIST_TRACKS = 50;

async function initSources() {
  try {
    const clientId = await play.getFreeClientID();
    await play.setToken({ soundcloud: { client_id: clientId } });
    console.log('SoundCloud ready.');
  } catch (err) {
    console.warn('SoundCloud init failed (SoundCloud may not work):', err.message);
  }
}

function fromYouTube(v, requestedBy) {
  return {
    title: v.title || 'Unknown title',
    url: v.url,
    durationSec: v.durationInSec || 0,
    thumbnail: v.thumbnails?.length ? v.thumbnails[v.thumbnails.length - 1].url : null,
    source: 'youtube',
    requestedBy,
  };
}

function fromSoundCloud(t, requestedBy) {
  return {
    title: t.name || 'Unknown title',
    url: t.permalink || t.url,
    durationSec: t.durationInSec || 0,
    thumbnail: t.thumbnail || null,
    source: 'soundcloud',
    requestedBy,
  };
}

async function searchFirst(query, requestedBy) {
  const yt = await play.search(query, { limit: 1, source: { youtube: 'video' } }).catch(() => []);
  if (yt.length) return fromYouTube(yt[0], requestedBy);

  const sc = await play.search(query, { limit: 1, source: { soundcloud: 'tracks' } }).catch(() => []);
  if (sc.length) return fromSoundCloud(sc[0], requestedBy);

  return null;
}

// Returns an array of tracks for a search term or a YouTube/SoundCloud URL.
async function resolve(query, requestedBy) {
  query = query.trim();
  const isUrl = /^https?:\/\//i.test(query);

  let kind = 'search';
  if (isUrl) {
    kind = await play.validate(query).catch(() => false);
    if (!kind && /soundcloud\.com/i.test(query)) kind = 'so_track';
  }

  switch (kind) {
    case 'yt_video': {
      const info = await play.video_basic_info(query);
      return [fromYouTube(info.video_details, requestedBy)];
    }
    case 'yt_playlist': {
      const playlist = await play.playlist_info(query, { incomplete: true });
      const videos = (await playlist.all_videos()).slice(0, MAX_PLAYLIST_TRACKS);
      return videos.map((v) => fromYouTube(v, requestedBy));
    }
    case 'so_track': {
      const t = await play.soundcloud(query);
      return [fromSoundCloud(t, requestedBy)];
    }
    case 'so_playlist': {
      const pl = await play.soundcloud(query);
      const tracks = (await pl.all_tracks()).slice(0, MAX_PLAYLIST_TRACKS);
      return tracks.map((t) => fromSoundCloud(t, requestedBy));
    }
    case 'search': {
      const track = await searchFirst(query, requestedBy);
      return track ? [track] : [];
    }
    default:
      throw new Error('That link isn\'t supported. Use a song name, or a YouTube / SoundCloud link.');
  }
}

async function getStream(track) {
  const s = await play.stream(track.url, { quality: 2 });
  return { stream: s.stream, type: s.type };
}

module.exports = { initSources, resolve, getStream };
