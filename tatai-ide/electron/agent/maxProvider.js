/**
 * tatAI Brain status. Brain runs through tatai.cloud (/api/agent/step);
 * no provider credentials ship inside the desktop app.
 */
function getMaxStatus() {
  return { configured: true, hasKey: true, baseUrl: "", model: "tatai-brain" };
}

module.exports = {
  getMaxStatus,
  writeMaxConfig: () => getMaxStatus(),
};
