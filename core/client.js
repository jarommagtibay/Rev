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
    MessageManager: 15,
    UserManager: {
      maxSize: 40,
      keepOverLimit: (user) => user.id === user.client.user?.id,
    },
    GuildMemberManager: {
      maxSize: 40,
      keepOverLimit: (member) => member.id === member.client.user?.id,
    },
    ReactionManager: 0,
    ReactionUserManager: 0,
    PresenceManager: 0,
    StageInstanceManager: 0,
    VoiceStateManager: 0,
    GuildStickerManager: 0,
    GuildEmojiManager: 0,
    GuildBanManager: 0,
    GuildInviteManager: 0,
    GuildScheduledEventManager: 0,
    AutoModerationRuleManager: 0,
    ThreadMemberManager: 0,
  }),
  sweepers: {
    ...Options.DefaultSweeperSettings,
    messages: {
      interval: 300, // every 5 minutes
      lifetime: 300, // sweep cached messages older than 5 minutes
    },
    users: {
      interval: 600, // every 10 minutes
      filter: () => (user) => user.id !== user.client.user?.id,
    },
  },
});
