const { getDefaultConfig } = require('expo/metro-config');
const config = getDefaultConfig(__dirname);
// Metro only needs the app. Skip SQL tools, Python, uploads and model weights.
const exclude = /[\\/]Friend_Footy_Ai[\\/](backend|\.venv|tools|logs|verification|database|dist)[\\/]/;
const defaults = config.resolver.blockList || [];
config.resolver.blockList = [exclude, ...[defaults].flat()];
module.exports = config;
