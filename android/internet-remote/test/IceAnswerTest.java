package com.rainfallstudio.remote;

public final class IceAnswerTest {
    static final String HOST = "candidate:1 1 udp 1 192.0.2.1 5000 typ host";
    static final String RELAY = "candidate:2 1 udp 2 192.0.2.2 5001 typ relay raddr 0.0.0.0 rport 0";
    static final String SDP = "v=0\r\nm=video 9 RTP/SAVPF 96\r\na=mid:video\r\na=end-of-candidates\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=mid:data\r\n";
    public static void main(String[] args) {
        IceAnswer answer = new IceAnswer();
        answer.add("video", 0, HOST, true);
        answer.add("data", 1, HOST + "\r\na=extra", false);
        assert SDP.equals(answer.resolve(SDP));
        answer.add("video", 0, RELAY, true);
        answer.add("video", 0, RELAY, true);
        String filled = answer.resolve(SDP);
        assert filled.equals(SDP.replace("a=end-of-candidates", "a=" + RELAY + "\r\na=end-of-candidates"));
        assert filled.equals(answer.resolve(filled));
        answer.remove(RELAY);
        assert SDP.equals(answer.resolve(SDP));
        answer.add(null, 1, HOST, false);
        assert answer.resolve(SDP).equals(SDP + "a=" + HOST + "\r\n");
        assert !answer.resolve(SDP.replace("application 9", "application 0")).contains(HOST);
        assert !new IceAnswer().resolve(SDP).contains("candidate:");
        System.out.println("ICE snapshot tests passed");
    }
}
