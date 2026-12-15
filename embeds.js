const { EmbedBuilder } = require('discord.js');

const BRAND = { name: 'Joystick DJ', color: 0x7c3aed, errorColor: 0xef4444 };
const PAGE_SIZE = 10;

const base = (color = BRAND.color) =>
  new EmbedBuilder().setColor(color).setFooter({ text: BRAND.name });

const truncate = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const clean = (s) => s.replace(/\[/g, '(').replace(/\]/g, ')');

function formatTime(sec) {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

const durationLabel = (t) => (t.durationSec ? formatTime(t.durationSec) : 'LIVE');
const sourceLabel = (s) => (s === 'soundcloud' ? 'SoundCloud' : 'YouTube');

function progressBar(elapsed, total, size = 16) {
  if (!total) return '▬'.repeat(size);
  const pos = Math.min(size - 1, Math.floor((elapsed / total) * size));
  return '▬'.repeat(pos) + '🔘' + '▬'.repeat(size - pos - 1);
}

function trackEmbed(heading, track, extra = []) {
  const e = base()
    .setAuthor({ name: heading })
    .setTitle(truncate(track.title, 256))
    .setURL(track.url)
    .addFields(
      { name: 'Duration', value: durationLabel(track), inline: true },
      { name: 'Source', value: sourceLabel(track.source), inline: true },
      { name: 'Requested by', value: track.requestedBy || 'Unknown', inline: true },
      ...extra,
    );
  if (track.thumbnail) e.setThumbnail(track.thumbnail);
  return e;
}

const queuedEmbed = (track, position) =>
  trackEmbed(position === 0 ? '🎧 Playing now' : '➕ Added to queue', track,
    position > 0 ? [{ name: 'Position', value: `#${position}`, inline: true }] : []);

const startedEmbed = (track) => trackEmbed('🎧 Now playing', track);

function nowPlayingEmbed(track, elapsedSec, session) {
  const bar = progressBar(elapsedSec, track.durationSec);
  const time = `${formatTime(elapsedSec)} / ${durationLabel(track)}`;
  return trackEmbed('🎧 Now playing', track, [
    { name: 'Progress', value: `${bar}\n\`${time}\`` },
    { name: 'Loop', value: session.loop, inline: true },
    { name: 'Volume', value: `${session.volume}%`, inline: true },
  ]);
}

function queueEmbed(session, page = 1) {
  const pages = Math.max(1, Math.ceil(session.queue.length / PAGE_SIZE));
  page = Math.min(Math.max(1, page), pages);
  const start = (page - 1) * PAGE_SIZE;
  const lines = session.queue
    .slice(start, start + PAGE_SIZE)
    .map((t, i) => `**${start + i + 1}.** [${truncate(clean(t.title), 60)}](${t.url}) • \`${durationLabel(t)}\``);

  const nowLine = session.current
    ? `[${truncate(clean(session.current.title), 70)}](${session.current.url}) • \`${durationLabel(session.current)}\``
    : '_Nothing playing_';

  return base()
    .setAuthor({ name: '📜 Queue' })
    .setDescription(`**Now playing**\n${nowLine}\n\n**Up next**\n${lines.join('\n') || '_Queue is empty_'}`)
    .setFooter({
      text: `${BRAND.name} • Page ${page}/${pages} • ${session.queue.length} queued • Loop: ${session.loop} • Volume: ${session.volume}%`,
    });
}

const infoEmbed = (text) => base().setDescription(text);
const errorEmbed = (text) => base(BRAND.errorColor).setDescription(`❌ ${text}`);

module.exports = { startedEmbed, queuedEmbed, nowPlayingEmbed, queueEmbed, infoEmbed, errorEmbed, formatTime };
