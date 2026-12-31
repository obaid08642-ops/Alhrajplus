import { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { cueAt, parseWebVtt, sanitizeCaptionUrl } from "../captions";
import { SITE_URL } from "../siteConfig";
import { colors } from "../theme";

// Synced WebVTT caption overlay for expo-video players (no sidecar
// subtitle API in expo-video). Fetches the seller-supplied track
// once, renders the active cue from player timeUpdate events.
// Renders nothing when there is no track, the fetch fails, or no
// cue is active -- never a fabricated caption.
export default function CaptionOverlay({ player, captionsUrl, testID }) {
  const url = sanitizeCaptionUrl(captionsUrl);
  const [cues, setCues] = useState([]);
  const [text, setText] = useState("");
  const cuesRef = useRef([]);
  cuesRef.current = cues;

  useEffect(() => {
    let alive = true;
    setCues([]);
    setText("");
    if (!url) return undefined;
    const absolute = url.startsWith("/")
      ? `${String(SITE_URL || "").replace(/\/+$/, "")}${url}` : url;
    fetch(absolute, { headers: { Accept: "text/vtt" } })
      .then((r) => (r && r.ok ? r.text() : ""))
      .then((body) => { if (alive) setCues(parseWebVtt(body)); })
      .catch(() => {});
    return () => { alive = false; };
  }, [url]);

  useEffect(() => {
    if (!player || !url) return undefined;
    let sub = null;
    try {
      player.timeUpdateEventInterval = 0.25;
      sub = player.addListener("timeUpdate", (event) => {
        const cue = cueAt(cuesRef.current,
          event && typeof event.currentTime === "number"
            ? event.currentTime : -1);
        setText(cue ? cue.text : "");
      });
    } catch (_) { /* player without events: no overlay, no crash */ }
    return () => { try { sub && sub.remove(); } catch (_) {} };
  }, [player, url]);

  if (!url || !text) return null;
  return (
    <View pointerEvents="none" style={styles.wrap} testID={testID}>
      <Text style={styles.text} accessibilityLiveRegion="polite">
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: "absolute", left: 16, right: 72, bottom: 96,
    alignItems: "center",
  },
  text: {
    color: colors.onMedia, backgroundColor: colors.mediaOverlay,
    fontSize: 16, lineHeight: 21, textAlign: "center",
    paddingHorizontal: 10, paddingVertical: 4, borderRadius: 6,
    overflow: "hidden",
  },
});
