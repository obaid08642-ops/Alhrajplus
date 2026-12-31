module.exports = function (api) {
    api.cache(true);
    return {
        // babel-preset-expo (SDK 54) already registers
        // react-native-worklets/plugin itself, after user plugins,
        // when react-native-worklets is installed. Listing it here
        // again duplicated the transform and, sitting before
        // worklets-core, also violated the worklets-last rule.
        // react-native-worklets-core (Filament) is a different
        // plugin and stays explicit.
        presets: ["babel-preset-expo"],
        plugins: [
            ["react-native-worklets-core/plugin", { processNestedWorklets: true }],
        ],
    };
};
