// One shared bot client, so every file uses the same one.
const { Client, GatewayIntentBits, Options } = require('discord.js');

module.exports = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
  makeCache: Options.cacheWithLimits({
    ...Options.DefaultMakeCacheSettings,
    MessageManager: 50,
    ReactionManager: 0,
    PresenceManager: 0,
    StageInstanceManager: 0,
    VoiceStateManager: 0,
    GuildStickerManager: 0,
    ThreadMemberManager: 0,
  }),
  sweepers: {
    ...Options.DefaultSweeperSettings,
    messages: {
      interval: 1800, // every 30 minutes
      lifetime: 1800, // sweep cached messages older than 30 minutes
    },
  },
});
