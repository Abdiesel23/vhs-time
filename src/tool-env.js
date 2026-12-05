'use strict';
// ffmpeg and ffprobe get the app's environment minus anything secret (the sign-in secret, SMTP password, API keys,
// webhooks): they need none of it, and a program's environment is easy to read by anything else running as the same
// user. GPU settings (NVIDIA_*, LIBVA_*, VK_*) and everything else pass through unchanged.
const SECRET_LOOKING = /SECRET|PASSWORD|PASSWD|TOKEN|WEBHOOK|API_KEY|_KEY$/i;

function toolEnv(extra) {
  const out = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!SECRET_LOOKING.test(k.replace(/_FILE$/, ''))) out[k] = v;
  }
  return { ...out, ...extra };
}

module.exports = { toolEnv };
