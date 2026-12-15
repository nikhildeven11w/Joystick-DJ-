const {
  SlashCommandBuilder,
  InteractionContextType,
  MessageFlags,
  PermissionsBitField,
} = require('discord.js');
const { resolve } = require('./sources');
const { getSession, createSession } = require('./player');
const E = require('./embeds');

const fail = (i, text) => i.reply({ embeds: [E.errorEmbed(text)], flags: MessageFlags.Ephemeral });
const guildOnly = (b) => b.setContexts(InteractionContextType.Guild);

// Returns the session if the user is allowed to control it, otherwise replies with an error.
function controlSession(i, { allowIdle = false } = {}) {
  const s = getSession(i.guildId);
  if (!s || (!allowIdle && !s.current && !s.queue.length)) {
    fail(i, 'Nothing is playing right now.');
    return null;
  }
  if (i.member.voice?.channelId !== s.channelId) {
    fail(i, 'Join my voice channel to use this command.');
    return null;
  }
  return s;
}

const defs = [
  {
    data: guildOnly(
      new SlashCommandBuilder()
        .setName('play')
        .setDescription('Play a song from YouTube or SoundCloud')
        .addStringOption((o) =>
          o.setName('song').setDescription('Song name or YouTube / SoundCloud link').setRequired(true),
        ),
    ),
    async run(i) {
      const vc = i.member.voice?.channel;
      if (!vc) return fail(i, 'Join a voice channel first.');

      const perms = vc.permissionsFor(i.guild.members.me);
      if (!perms?.has([PermissionsBitField.Flags.Connect, PermissionsBitField.Flags.Speak])) {
        return fail(i, 'I need **Connect** and **Speak** permissions in that voice channel.');
      }

      let session = getSession(i.guildId);
      if (session?.channelId && session.channelId !== vc.id && (session.current || session.queue.length)) {
        return fail(i, `I'm already playing in <#${session.channelId}>.`);
      }

      await i.deferReply();
      let tracks;
      try {
        tracks = await resolve(i.options.getString('song', true), i.member.displayName);
      } catch (err) {
        console.error('Resolve failed:', err.message);
        return i.editReply({ embeds: [E.errorEmbed(err.message.startsWith('That link') ? err.message : 'Could not load that song. Try another one.')] });
      }
      if (!tracks.length) return i.editReply({ embeds: [E.errorEmbed('No results found.')] });

      session ??= createSession(i.guildId);
      session.textChannel = i.channel;
      try {
        await session.connect(vc);
      } catch {
        return i.editReply({ embeds: [E.errorEmbed('Could not join the voice channel. Try again.')] });
      }

      const startsNow = !session.current && session.queue.length === 0;
      session.enqueue(tracks);

      if (tracks.length > 1) {
        return i.editReply({ embeds: [E.infoEmbed(`➕ Added **${tracks.length} tracks** to the queue.`)] });
      }
      return i.editReply({ embeds: [E.queuedEmbed(tracks[0], startsNow ? 0 : session.queue.length)] });
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('pause').setDescription('Pause the music')),
    async run(i) {
      const s = controlSession(i);
      if (!s) return;
      s.pause();
      return i.reply({ embeds: [E.infoEmbed('⏸️ Paused.')] });
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('resume').setDescription('Resume the music')),
    async run(i) {
      const s = controlSession(i);
      if (!s) return;
      s.resume();
      return i.reply({ embeds: [E.infoEmbed('▶️ Resumed.')] });
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('skip').setDescription('Skip the current song')),
    async run(i) {
      const s = controlSession(i);
      if (!s) return;
      if (!s.current) return fail(i, 'Nothing is playing right now.');
      const title = s.current.title;
      s.skip();
      return i.reply({ embeds: [E.infoEmbed(`⏭️ Skipped **${title}**.`)] });
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('stop').setDescription('Stop the music and leave the channel')),
    async run(i) {
      const s = controlSession(i, { allowIdle: true });
      if (!s) return;
      s.destroy();
      return i.reply({ embeds: [E.infoEmbed('⏹️ Stopped and left the voice channel.')] });
    },
  },
  {
    data: guildOnly(
      new SlashCommandBuilder()
        .setName('queue')
        .setDescription('Show the queue')
        .addIntegerOption((o) => o.setName('page').setDescription('Page number').setMinValue(1)),
    ),
    async run(i) {
      const s = getSession(i.guildId);
      if (!s || (!s.current && !s.queue.length)) return fail(i, 'The queue is empty.');
      return i.reply({ embeds: [E.queueEmbed(s, i.options.getInteger('page') ?? 1)] });
    },
  },
  {
    data: guildOnly(
      new SlashCommandBuilder()
        .setName('volume')
        .setDescription('Set the volume (1-100)')
        .addIntegerOption((o) =>
          o.setName('level').setDescription('Volume from 1 to 100').setMinValue(1).setMaxValue(100).setRequired(true),
        ),
    ),
    async run(i) {
      const s = controlSession(i);
      if (!s) return;
      const level = i.options.getInteger('level', true);
      s.setVolume(level);
      return i.reply({ embeds: [E.infoEmbed(`🔊 Volume set to **${level}%**.`)] });
    },
  },
  {
    data: guildOnly(
      new SlashCommandBuilder()
        .setName('loop')
        .setDescription('Set loop mode')
        .addStringOption((o) =>
          o
            .setName('mode')
            .setDescription('Loop mode')
            .setRequired(true)
            .addChoices(
              { name: 'Off', value: 'off' },
              { name: 'Current track', value: 'track' },
              { name: 'Whole queue', value: 'queue' },
            ),
        ),
    ),
    async run(i) {
      const s = controlSession(i);
      if (!s) return;
      s.loop = i.options.getString('mode', true);
      return i.reply({ embeds: [E.infoEmbed(`🔁 Loop mode: **${s.loop}**.`)] });
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('nowplaying').setDescription('Show the current song')),
    async run(i) {
      const s = getSession(i.guildId);
      if (!s?.current) return fail(i, 'Nothing is playing right now.');
      return i.reply({ embeds: [E.nowPlayingEmbed(s.current, s.elapsedSec, s)] });
    },
  },
  {
    data: guildOnly(
      new SlashCommandBuilder()
        .setName('remove')
        .setDescription('Remove a song from the queue')
        .addIntegerOption((o) =>
          o.setName('position').setDescription('Position shown in /queue').setMinValue(1).setRequired(true),
        ),
    ),
    async run(i) {
      const s = controlSession(i);
      if (!s) return;
      const removed = s.remove(i.options.getInteger('position', true));
      if (!removed) return fail(i, 'No song at that position.');
      return i.reply({ embeds: [E.infoEmbed(`🗑️ Removed **${removed.title}**.`)] });
    },
  },
  {
    data: guildOnly(new SlashCommandBuilder().setName('clear').setDescription('Clear the queue (keeps the current song)')),
    async run(i) {
      const s = controlSession(i);
      if (!s) return;
      const n = s.clear();
      return i.reply({ embeds: [E.infoEmbed(`🧹 Cleared **${n}** song${n === 1 ? '' : 's'} from the queue.`)] });
    },
  },
];

module.exports = {
  commands: defs.map((d) => d.data.toJSON()),
  handlers: Object.fromEntries(defs.map((d) => [d.data.name, d.run])),
};
