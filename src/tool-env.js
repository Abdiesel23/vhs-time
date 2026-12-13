'use strict';
// ffmpeg and ffprobe get the app's settings (its environment) minus anything secret or personal: the sign-in secret,
// passwords, API keys, webhooks, email addresses, usernames and service addresses. They need none of it, and ffmpeg
// reads files from outside (downloaded movies), so it's kept from printing them in an error or a crash report.
//
// What this does NOT do: stop a deliberately misbehaving ffmpeg (say, one tricked by a booby-trapped movie file) from
// reading the secrets anyway. It runs as the same user as the app, and Linux lets a program read the settings another
// program of the same user was started with (/proc/<id>/environ). What limits the damage then is the container: its
// own files and network, and no-new-privileges, so nothing in it can gain more rights. Keep the image updated, as
// ffmpeg's security fixes come with it. (Really keeping secrets from ffmpeg would mean running it as another user.)
//
// Settings are hidden by name, not passed by a list of known-good ones: graphics drivers (NVIDIA_*, LIBVA_*, VK_*,
// Intel's and AMD's) look for many different settings, and leaving one out would quietly turn off GPU conversion.
const SECRET_LOOKING =
  /SECRET|PASSWORD|PASSWD|PASSPHRASE|PASS$|TOKEN|WEBHOOK|API_KEY|_KEY$|PRIVATE|CREDENTIAL|AUTH|COOKIE/i;
// personal, or where things are on your network: never needed for video
const PERSONAL = /EMAIL|USERNAME|_USER($|_)|_URL$/i;

function toolEnv(extra) {
  const out = {};
  for (const [k, v] of Object.entries(process.env)) {
    const name = k.replace(/_FILE$/i, '');
    if (!SECRET_LOOKING.test(name) && !PERSONAL.test(name)) out[k] = v;
  }
  return { ...out, ...extra };
}

module.exports = { toolEnv };
