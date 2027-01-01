package com.rainfallstudio.remote;

import java.util.LinkedHashMap;
import java.util.Map;

// Only use callbacks from this peer when its local description has no candidates.
final class IceAnswer {
    private final Map<String, String> lines = new LinkedHashMap<>();

    void add(String mid, int index, String value, boolean relayOnly) {
        if (value == null || !value.startsWith("candidate:") || value.indexOf('\n') >= 0 || value.indexOf('\r') >= 0
                || lines.size() >= 32 || (relayOnly && !value.contains(" typ relay "))) return;
        lines.put(value, mid == null || mid.isEmpty() ? "#" + index : mid);
    }

    void remove(String value) { lines.remove(value); }

    String resolve(String sdp) {
        if (sdp.contains("a=candidate:") || lines.isEmpty()) return sdp;
        String eol = sdp.contains("\r\n") ? "\r\n" : "\n";
        String[] parts = sdp.split(eol + "m=", -1);
        boolean changed = false;
        for (int i = 1; i < parts.length; i++) {
            String block = parts[i];
            String[] media = block.split(eol, 2)[0].split(" ");
            if (media.length < 2 || "0".equals(media[1])) continue;
            int end = block.indexOf("a=end-of-candidates");
            StringBuilder extra = new StringBuilder();
            for (Map.Entry<String, String> entry : lines.entrySet()) {
                String id = entry.getValue();
                if (id.equals("#" + (i-1)) || (eol + block + eol).contains(eol + "a=mid:" + id + eol)) {
                    extra.append("a=").append(entry.getKey()).append(eol);
                }
            }
            if (extra.length() == 0) continue;
            if (end < 0) {
                if (!block.endsWith(eol)) block += eol;
                end = block.length();
            }
            parts[i] = block.substring(0, end) + extra + block.substring(end);
            changed = true;
        }
        return changed ? String.join(eol + "m=", parts) : sdp;
    }
}
