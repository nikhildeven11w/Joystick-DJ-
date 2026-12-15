const {
  joinVoiceChannel,
  createAudioPlayer,
  createAudioResource,
  AudioPlayerStatus,
  VoiceConnectionStatus,
  NoSubscriberBehavior,
  entersState,
} = require('@discordjs/voice');
const { getStream } = require('./sources');
const { startedEmbed, infoEmbed, errorEmbed } = require('./embeds');

const IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const ALONE_TIMEOUT_MS = 60 * 1000;

const sessions = new Map(); // guildId -> GuildSession (each server is fully separate)

class GuildSession {
  constructor(guildId, onDestroy) {
    this.guildId = guildId;
    this.onDestroy = onDestroy;
    this.queue = []; // upcoming tracks
    this.current = null;
    this.loop = 'off'; // off | track | queue
    this.volume = 50;
    this.connection = null;
    this.channelId = null;
    this.textChannel = null;
    this.resource = null;
    this.skipping = false;
    this.failed = false;
    this.destroyed = false;
    this.idleTimer = null;
    this.aloneTimer = null;

    this.player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Pause } });
    this.player.on(AudioPlayerStatus.Idle, () => this._onTrackEnd());
    this.player.on('error', (err) => {
      console.error('Audio player error:', err.message);
      this.failed = true; // player goes Idle right after this and moves on
      const title = err.resource?.metadata?.title ?? 'this track';
      this._send(errorEmbed(`Playback failed for **${title}**. Skipping.`));
    });
  }

  _send(embed) {
    this.textChannel?.send({ embeds: [embed] }).catch(() => {});
  }

  async connect(voiceChannel) {
    const alive = this.connection && this.connection.state.status !== VoiceConnectionStatus.Destroyed;
    if (alive && this.channelId === voiceChannel.id) return;
    if (alive) this.connection.destroy();

    this.channelId = voiceChannel.id;
    const connection = joinVoiceChannel({
      channelId: voiceChannel.id,
      guildId: this.guildId,
      adapterCreator: voiceChannel.guild.voiceAdapterCreator,
      selfDeaf: true,
    });
    this.connection = connection;

    connection.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
        ]);
      } catch {
        if (this.connection === connection) this.destroy();
      }
    });

    try {
      await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
    } catch (err) {
      if (this.connection === connection) this.destroy();
      throw err;
    }
    connection.subscribe(this.player);
  }

  enqueue(tracks) {
    this.queue.push(...tracks);
    clearTimeout(this.idleTimer);
    if (!this.current) this._playNext(false);
  }

  async _playNext(announce) {
    if (this.destroyed) return;
    const track = this.queue.shift();
    if (!track) {
      this._startIdleTimer();
      return;
    }

    this.current = track;
    try {
      const { stream, type } = await getStream(track);
      if (this.destroyed) {
        stream.destroy?.();
        return;
      }
      const resource = createAudioResource(stream, {
        inputType: type,
        inlineVolume: true,
        metadata: track,
      });
      resource.volume.setVolume(this.volume / 100);
      this.resource = resource;
      this.player.play(resource);
      if (announce) this._send(startedEmbed(track));
    } catch (err) {
      console.error('Stream failed:', err.message);
      this._send(errorEmbed(`Couldn't play **${track.title}**. Skipping.`));
      this.current = null;
      this._playNext(true);
    }
  }

  _onTrackEnd() {
    if (this.destroyed) return;
    const finished = this.current;
    this.current = null;
    this.resource = null;

    if (finished && !this.failed) {
      if (this.loop === 'track' && !this.skipping) this.queue.unshift(finished);
      else if (this.loop === 'queue') this.queue.push(finished);
    }
    this.skipping = false;
    this.failed = false;
    this._playNext(true);
  }

  pause() {
    return this.player.pause();
  }

  resume() {
    return this.player.unpause();
  }

  skip() {
    this.skipping = true;
    this.player.stop(true);
  }

  setVolume(v) {
    this.volume = v;
    this.resource?.volume?.setVolume(v / 100);
  }

  remove(position) {
    if (position < 1 || position > this.queue.length) return null;
    return this.queue.splice(position - 1, 1)[0];
  }

  clear() {
    const n = this.queue.length;
    this.queue = [];
    return n;
  }

  get elapsedSec() {
    return this.resource ? Math.floor(this.resource.playbackDuration / 1000) : 0;
  }

  _startIdleTimer() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this._send(infoEmbed('👋 Left the voice channel because nothing was playing.'));
      this.destroy();
    }, IDLE_TIMEOUT_MS);
  }

  setAlone(isAlone) {
    if (isAlone && !this.aloneTimer) {
      this.aloneTimer = setTimeout(() => {
        this._send(infoEmbed('👋 Left the voice channel because everyone left.'));
        this.destroy();
      }, ALONE_TIMEOUT_MS);
    } else if (!isAlone && this.aloneTimer) {
      clearTimeout(this.aloneTimer);
      this.aloneTimer = null;
    }
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    clearTimeout(this.idleTimer);
    clearTimeout(this.aloneTimer);
    this.queue = [];
    this.current = null;
    this.player.stop(true);
    if (this.connection && this.connection.state.status !== VoiceConnectionStatus.Destroyed) {
      this.connection.destroy();
    }
    this.onDestroy();
  }
}

const getSession = (guildId) => sessions.get(guildId);

function createSession(guildId) {
  const s = new GuildSession(guildId, () => sessions.delete(guildId));
  sessions.set(guildId, s);
  return s;
}

// Leave automatically if all humans leave the voice channel.
function handleVoiceStateUpdate(oldState) {
  const session = sessions.get(oldState.guild.id);
  if (!session || !session.channelId) return;
  const channel = oldState.guild.channels.cache.get(session.channelId);
  if (!channel) return;
  const humans = channel.members.filter((m) => !m.user.bot).size;
  session.setAlone(humans === 0);
}

module.exports = { getSession, createSession, handleVoiceStateUpdate };
