/**
 * Do NOT codesign here for universal builds.
 * Signing each arch before merge makes CodeResources differ and
 * @electron/universal fails. Resign in scripts/package-mac-release.sh
 * after the universal .app exists.
 */
exports.default = async function afterPack() {};
