const {
  Client,
  GatewayIntentBits,
  Events,
  REST,
  Routes,
  MessageFlags,
  ActivityType,
} = require('discord.js');
const { commands, handlers } = require('./src/commands');
const { handleVoiceStateUpdate } = require('./src/player');
const { initSources } = require('./src/sources');
const { errorEmbed } = require('./src/embeds');

const { DISCORD_TOKEN, CLIENT_ID, GUILD_ID } = process.env;
if (!DISCORD_TOKEN || !CLIENT_ID) {
  console.error('Missing DISCORD_TOKEN or CLIENT_ID environment variable.');
  process.exit(1);
}

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
});

async function registerCommands() {
  const rest = new REST().setToken(DISCORD_TOKEN);
  const route = GUILD_ID
    ? Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID)
    : Routes.applicationCommands(CLIENT_ID);
  await rest.put(route, { body: commands });
  console.log(`Registered ${commands.length} slash commands${GUILD_ID ? ' (guild)' : ' (global)'}.`);
}

client.once(Events.ClientReady, async (c) => {
  console.log(`Logged in as ${c.user.tag}`);
  c.user.setActivity('/play', { type: ActivityType.Listening });
  await initSources();
});

client.on(Events.VoiceStateUpdate, handleVoiceStateUpdate);

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand() || !interaction.inGuild()) return;
  const handler = handlers[interaction.commandName];
  if (!handler) return;

  try {
    await handler(interaction);
  } catch (err) {
    console.error(`Command /${interaction.commandName} failed:`, err);
    const msg = { embeds: [errorEmbed('Something went wrong. Please try again.')], flags: MessageFlags.Ephemeral };
    if (interaction.deferred || interaction.replied) await interaction.followUp(msg).catch(() => {});
    else await interaction.reply(msg).catch(() => {});
  }
});

process.on('unhandledRejection', (err) => console.error('Unhandled rejection:', err));

(async () => {
  await registerCommands();
  await client.login(DISCORD_TOKEN);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
