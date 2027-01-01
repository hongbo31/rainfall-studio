package main

import (
	"net"
	"strings"
	"testing"
	"time"

	"github.com/pion/turn/v4"
)

func TestInProcessRelay(t *testing.T) {
	// No tunnel, screen capture or physical device. Both allocations are loopback only.
	local := net.IPv4(127, 0, 0, 1)
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	secret := strings.Repeat("T", 40)
	srv, err := newRelayServer(ln, secret, local)
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()
	allocate := func() net.PacketConn {
		conn, err := net.DialTimeout("tcp4", ln.Addr().String(), time.Second)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { conn.Close() })
		name, password, err := turn.GenerateLongTermTURNRESTCredentials(secret, "trial", time.Minute)
		if err != nil {
			t.Fatal(err)
		}
		client, err := turn.NewClient(&turn.ClientConfig{TURNServerAddr: ln.Addr().String(), Conn: turn.NewSTUNConn(conn), Username: name, Password: password})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(client.Close)
		if err = client.Listen(); err != nil {
			t.Fatal(err)
		}
		relay, err := client.Allocate()
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { relay.Close() })
		return relay
	}
	a, b := allocate(), allocate()
	for _, pair := range [][2]net.PacketConn{{a, b}, {b, a}} {
		from, to := pair[0], pair[1]
		if _, err = to.WriteTo([]byte("ready"), from.LocalAddr()); err != nil {
			t.Fatal(err)
		}
		if _, err = from.WriteTo([]byte("frame"), to.LocalAddr()); err != nil {
			t.Fatal(err)
		}
		buf := make([]byte, 32)
		to.SetReadDeadline(time.Now().Add(3 * time.Second))
		for {
			n, _, e := to.ReadFrom(buf)
			if e != nil {
				t.Fatal(e)
			}
			if string(buf[:n]) == "frame" {
				break
			}
		}
	}
}
