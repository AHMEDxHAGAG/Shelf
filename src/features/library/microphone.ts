type Input = Pick<MediaDeviceInfo, "deviceId" | "label">;

export async function microphoneInputs(): Promise<Input[]> {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter(d => d.kind === "audioinput" && d.deviceId && d.deviceId !== "communications");
  } catch {
    // Device enumeration can be restricted even when capture is available.
    return [];
  }
}

// The headset's hands-free profile can downgrade all system playback, including
// the radio. Leave other default inputs (such as a USB desk mic) alone.
export function stereoFriendlyInput(inputs: Input[], activeLabel?: string) {
  const source = activeLabel || inputs.find(d => d.deviceId === "default")?.label || inputs[0]?.label;
  const headset = /bluetooth|hands[ -]?free|headset|airpods|earbuds|galaxy buds|\bhfp\b|\bhsp\b/i;
  if (!source || !headset.test(source)) return undefined;
  return inputs.find(d => d.deviceId !== "default" && !headset.test(d.label) &&
    /built[ -]?in|internal|integrated|macbook|microphone array|digital mic|laptop/i.test(d.label))?.deviceId;
}

export async function openMicrophone(choice: string, valid: () => boolean, update: (inputs: Input[]) => void) {
  const capture = async (id?: string) => {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true, noiseSuppression: true,
        ...(id ? { deviceId: { exact: id } } : {}),
      },
      video: false,
    });
    const track = stream.getAudioTracks()[0];
    if (!track) throw new Error("No microphone track");
    return track;
  };
  const inputs = await microphoneInputs();
  if (!valid()) return;
  const preferred = choice === "auto" ? stereoFriendlyInput(inputs) : choice;
  let track = await capture(preferred === "default" ? undefined : preferred);
  if (!valid()) { track.stop(); return; }

  // On first permission browsers hide labels until the microphone is open.
  // Resolve the route before sending any audio to the room.
  const revealed = await microphoneInputs();
  if (!valid()) { track.stop(); return; }
  update(revealed);
  if (choice === "auto" && !preferred) {
    const builtIn = stereoFriendlyInput(revealed, track.label);
    if (builtIn && builtIn !== track.getSettings?.().deviceId) {
      try {
        const replacement = await capture(builtIn);
        track.stop();
        track = replacement;
      } catch {
        // Keep the working default if the alternate device is unavailable.
      }
    }
  }
  if (!valid()) { track.stop(); return; }
  return track;
}
