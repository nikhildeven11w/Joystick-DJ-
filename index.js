'use strict';

require('dotenv').config();

const {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  EmbedBuilder,
  PermissionsBitField,
} = require('discord.js');
const {
  joinVoiceChannel,
  createAudioPlayer,
  createAudioResource,
  AudioPlayerStatus,
  VoiceConnectionStatus,
  entersState,
  NoSubscriberBehavior,
  StreamType,
} = require('@discordjs/voice');
const play = require('@iamtraction/play-dl');
const { once } = require('node:events');

const TOKEN = process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.CLIENT_ID;
const GUILD_ID = process.env.GUILD_ID;

if (!TOKEN || !CLIENT_ID) {
  console.error('Missing DISCORD_TOKEN or CLIENT_ID environment variable.');
  process.exit(1);
}

const BRAND = 'Joystick DJ';
const COLOR = 0x8b5cf6;
const sessions = new Map();

const commands = [
  new SlashCommandBuilder().setName('play').setDescription('Play a song').addStringOption(o => o.setName('song').setDescription('Song name or supported YouTube/SoundCloud URL').setRequired(true)),
  new SlashCommandBuilder().setName('pause').setDescription('Pause the current song'),
  new SlashCommandBuilder().setName('resume').setDescription('Resume the current song'),
  new SlashCommandBuilder().setName('skip').setDescription('Skip the current song'),
  new SlashCommandBuilder().setName('stop').setDescription('Stop music and clear the queue'),
  new SlashCommandBuilder().setName('queue').setDescription('Show the music queue'),
  new SlashCommandBuilder().setName('volume').setDescription('Set music volume').addIntegerOption(o => o.setName('level').setDescription('Volume from 0 to 100').setMinValue(0).setMaxValue(100).setRequired(true)),
  new SlashCommandBuilder().setName('loop').setDescription('Set loop mode').addStringOption(o => o.setName('mode').setDescription('Loop mode').setRequired(true).addChoices({ name: 'Off', value: 'off' }, { name: 'Song', value: 'song' }, { name: 'Queue', value: 'queue' })),
  new SlashCommandBuilder().setName('nowplaying').setDescription('Show the current song'),
  new SlashCommandBuilder().setName('remove').setDescription('Remove a queued song').addIntegerOption(o => o.setName('position').setDescription('Queue position, starting at 1').setMinValue(1).setRequired(true)),
  new SlashCommandBuilder().setName('clear').setDescription('Clear upcoming songs from the queue'),
].map(c => c.toJSON());

const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });

function embed(title, description, color = COLOR) {
  return new EmbedBuilder().setColor(color).setTitle(title).setDescription(description).setFooter({ text: BRAND }).setTimestamp();
}

function getSession(guildId) {
  let s = sessions.get(guildId);
  if (!s) {
    const player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Pause } });
    s = { guildId, player, connection: null, queue: [], current: null, loop: 'off', volume: 70, starting: false };
    player.on(AudioPlayerStatus.Idle, () => {
      if (s.loop === 'song' && s.current) s.queue.unshift(s.current);
      else if (s.loop === 'queue' && s.current) s.queue.push(s.current);
      s.current = null;
      void playNext(s);
    });
    player.on('error', error => {
      console.error(`[${guildId}] Audio player error:`, error.message);
      s.current = null;
      void playNext(s);
    });
    sessions.set(guildId, s);
  }
  return s;
}

function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return 'Live / Unknown';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

function isHttpUrl(value) {
  try { const u = new URL(value); return u.protocol === 'http:' || u.protocol === 'https:'; }
  catch { return false; }
}

async function resolveTrack(input) {
  const value = input.trim();
  if (/open\.spotify\.com|spotify:/i.test(value)) {
    throw new Error('Spotify links are not directly playable. Search the song title instead.');
  }

  if (isHttpUrl(value)) {
    if (play.yt_validate(value) === 'video') {
      const info = await play.video_info(value);
      const v = info.video_details;
      return { title: v.title || 'Unknown title', url: v.url || value, duration: Number(v.durationInSec) || 0, source: 'YouTube', requestedBy: null };
    }
    if (play.so_validate(value) === 'track') {
      const info = await play.soundcloud(value);
      const track = Array.isArray(info) ? info[0] : info;
      return { title: track?.name || track?.title || 'SoundCloud track', url: track?.url || value, duration: Number(track?.durationInSec) || 0, source: 'SoundCloud', requestedBy: null };
    }
    throw new Error('Unsupported link. Use a YouTube video or SoundCloud track URL, or search by song name.');
  }

  let results = await play.search(value, { limit: 1, source: { youtube: 'video' } });
  if (!results || !results.length) {
    results = await play.search(value, { limit: 1, source: { soundcloud: 'tracks' } });
  }
  if (!results || !results.length) throw new Error('No matching song found on YouTube or SoundCloud. Try another search phrase.');
  const item = results[0];
  const source = item.url?.includes('soundcloud.com') ? 'SoundCloud' : 'YouTube';
  return {
    title: item.title || 'Unknown title',
    url: item.url,
    duration: Number(item.durationInSec) || 0,
    source,
    requestedBy: null,
  };
}

async function connectVoice(channel, session) {
  const permissions = channel.permissionsFor(channel.guild.members.me);
  if (!permissions?.has([PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.Connect, PermissionsBitField.Flags.Speak])) {
    throw new Error('I need View Channel, Connect, and Speak permissions in that voice channel.');
  }

  if (session.connection && session.connection.state.status !== VoiceConnectionStatus.Destroyed && session.connection.joinConfig.channelId === channel.id) {
    if (session.connection.state.status === VoiceConnectionStatus.Ready) return session.connection;
    await entersState(session.connection, VoiceConnectionStatus.Ready, 20_000);
    return session.connection;
  }

  if (session.connection) {
    try { session.connection.destroy(); } catch {}
    session.connection = null;
  }

  const connection = joinVoiceChannel({
    channelId: channel.id,
    guildId: channel.guild.id,
    adapterCreator: channel.guild.voiceAdapterCreator,
    selfDeaf: true,
    selfMute: false,
  });
  session.connection = connection;
  connection.subscribe(session.player);
  connection.on('error', error => console.error(`[${session.guildId}] Voice connection error:`, error.message));
  connection.on(VoiceConnectionStatus.Disconnected, async () => {
    try {
      await Promise.race([
        entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
        entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
      ]);
    } catch {
      if (session.connection === connection) {
        connection.destroy();
        session.connection = null;
        session.player.stop(true);
      }
    }
  });

  try {
    await entersState(connection, VoiceConnectionStatus.Ready, 25_000);
    console.log(`[${session.guildId}] Voice connection ready in ${channel.name}`);
    return connection;
  } catch (error) {
    console.error(`[${session.guildId}] Voice ready timeout:`, error);
    connection.destroy();
    if (session.connection === connection) session.connection = null;
    throw new Error(`Voice connection failed (${error.message}). Check bot permissions and Discord voice access.`);
  }
}

async function startTrack(session, track) {
  session.starting = true;
  try {
    const streamData = await play.stream(track.url);
    const resource = createAudioResource(streamData.stream, {
      inputType: streamData.type || StreamType.Arbitrary,
      inlineVolume: true,
      metadata: track,
    });
    resource.volume.setVolume(session.volume / 100);
    session.current = track;
    session.player.play(resource);
    console.log(`[${session.guildId}] Now playing: ${track.title}`);
  } finally {
    session.starting = false;
  }
}

async function playNext(session) {
  if (session.current || session.starting) return;
  const next = session.queue.shift();
  if (!next) return;
  try {
    await startTrack(session, next);
  } catch (error) {
    console.error(`[${session.guildId}] Track failed (${next.title}):`, error.message);
    session.current = null;
    setTimeout(() => void playNext(session), 250);
  }
}

async function requireVoice(interaction) {
  const memberChannel = interaction.member.voice?.channel;
  if (!memberChannel) throw new Error('Join a voice channel first, then use this command.');
  const session = getSession(interaction.guildId);
  await connectVoice(memberChannel, session);
  return { session, memberChannel };
}

async function handlePlay(interaction) {
  const song = interaction.options.getString('song', true);
  await interaction.deferReply();
  const { session } = await requireVoice(interaction);
  const track = await resolveTrack(song);
  track.requestedBy = interaction.user.username;

  if (!session.current && !session.starting) {
    await startTrack(session, track);
    return interaction.editReply({ embeds: [embed('▶ Now Playing', `**[${track.title}](${track.url})**\nSource: ${track.source}\nDuration: ${formatDuration(track.duration)}\nRequested by: ${interaction.user}`)] });
  }

  session.queue.push(track);
  return interaction.editReply({ embeds: [embed('➕ Added to Queue', `**[${track.title}](${track.url})**\nPosition: **${session.queue.length}**\nSource: ${track.source}`)] });
}

client.once('ready', async () => {
  console.log(`${BRAND} online as ${client.user.tag}`);
  try {
    const rest = new REST({ version: '10' }).setToken(TOKEN);
    if (GUILD_ID) await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body: commands });
    else await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commands });
    console.log('Joystick DJ slash commands registered.');
  } catch (error) {
    console.error('Slash command registration failed:', error);
  }
});

client.on('interactionCreate', async interaction => {
  if (!interaction.isChatInputCommand()) return;
  try {
    if (!interaction.inGuild()) return interaction.reply({ content: 'This command only works inside a server.', ephemeral: true });

    const name = interaction.commandName;
    if (name === 'play') return await handlePlay(interaction);

    const session = sessions.get(interaction.guildId);
    if (name === 'pause') {
      if (!session?.current || !session.player.pause()) throw new Error('Nothing is currently playing.');
      return interaction.reply({ embeds: [embed('⏸ Paused', 'Playback has been paused.')] });
    }
    if (name === 'resume') {
      if (!session?.current || !session.player.unpause()) throw new Error('There is no paused song to resume.');
      return interaction.reply({ embeds: [embed('▶ Resumed', 'Playback has resumed.')] });
    }
    if (name === 'skip') {
      if (!session?.current) throw new Error('Nothing is currently playing.');
      session.loop = 'off';
      session.player.stop(true);
      return interaction.reply({ embeds: [embed('⏭ Skipped', 'Moving to the next song.')] });
    }
    if (name === 'stop') {
      if (!session) throw new Error('There is no active music session.');
      session.queue = [];
      session.loop = 'off';
      session.current = null;
      session.player.stop(true);
      if (session.connection) { session.connection.destroy(); session.connection = null; }
      return interaction.reply({ embeds: [embed('⏹ Stopped', 'Playback stopped and the queue was cleared.')] });
    }
    if (name === 'queue') {
      if (!session || (!session.current && !session.queue.length)) throw new Error('The queue is empty.');
      const lines = [];
      if (session.current) lines.push(`**Now:** [${session.current.title}](${session.current.url})`);
      session.queue.slice(0, 10).forEach((t, i) => lines.push(`**${i + 1}.** [${t.title}](${t.url}) · ${formatDuration(t.duration)}`));
      if (session.queue.length > 10) lines.push(`…and ${session.queue.length - 10} more`);
      return interaction.reply({ embeds: [embed(`🎶 Queue · ${session.queue.length} upcoming`, lines.join('\n'))] });
    }
    if (name === 'volume') {
      if (!session?.current) throw new Error('Play a song before changing volume.');
      const level = interaction.options.getInteger('level', true);
      const resource = session.player.state.resource;
      if (!resource?.volume) throw new Error('Volume control is unavailable for the current stream.');
      session.volume = level;
      resource.volume.setVolume(level / 100);
      return interaction.reply({ embeds: [embed('🔊 Volume Updated', `Volume set to **${level}%**.`)] });
    }
    if (name === 'loop') {
      const mode = interaction.options.getString('mode', true);
      const s = getSession(interaction.guildId);
      s.loop = mode;
      return interaction.reply({ embeds: [embed('🔁 Loop Mode', `Loop mode set to **${mode}**.`)] });
    }
    if (name === 'nowplaying') {
      if (!session?.current) throw new Error('Nothing is currently playing.');
      const t = session.current;
      return interaction.reply({ embeds: [embed('🎧 Now Playing', `**[${t.title}](${t.url})**\nSource: ${t.source}\nDuration: ${formatDuration(t.duration)}\nRequested by: ${t.requestedBy || 'Unknown'}`)] });
    }
    if (name === 'remove') {
      if (!session?.queue.length) throw new Error('The queue is empty.');
      const position = interaction.options.getInteger('position', true) - 1;
      if (position < 0 || position >= session.queue.length) throw new Error(`Choose a position from 1 to ${session.queue.length}.`);
      const [removed] = session.queue.splice(position, 1);
      return interaction.reply({ embeds: [embed('🗑 Removed', `Removed **${removed.title}** from the queue.`)] });
    }
    if (name === 'clear') {
      if (!session?.queue.length) throw new Error('The queue is already empty.');
      const count = session.queue.length;
      session.queue = [];
      return interaction.reply({ embeds: [embed('🧹 Queue Cleared', `Removed **${count}** upcoming song(s).`)] });
    }
  } catch (error) {
    console.error(`Command error (${interaction.commandName}):`, error);
    const message = error.message || 'An unexpected error occurred.';
    const payload = { content: `⚠️ ${message}`, ephemeral: true };
    if (interaction.deferred || interaction.replied) return interaction.followUp(payload).catch(() => {});
    return interaction.reply(payload).catch(() => {});
  }
});

client.on('error', error => console.error('Discord client error:', error));
process.on('unhandledRejection', error => console.error('Unhandled rejection:', error));
process.on('uncaughtException', error => {
  console.error('Uncaught exception:', error);
  process.exit(1);
});

client.login(TOKEN);
