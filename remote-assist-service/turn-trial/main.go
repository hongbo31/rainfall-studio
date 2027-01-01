// The cpolar trial tunnels TURN over TCP. Both peers relay via sockets on this host.
package main

import (
	"errors"
	"log"
	"net"
	"os"
	"os/signal"
	"sync"

	"github.com/pion/logging"
	"github.com/pion/turn/v4"
)

type trialRelay struct {
	turn.RelayAddressGeneratorPortRange
	ports sync.Map
}

type trialSocket struct {
	net.PacketConn
	relay *trialRelay
	port  int
}

func (r *trialRelay) AllocatePacketConn(network string, requested int) (net.PacketConn, net.Addr, error) {
	if requested != 0 && (requested < int(r.MinPort) || requested > int(r.MaxPort)) {
		return nil, nil, errors.New("relay port out of range")
	}
	socket, addr, err := r.RelayAddressGeneratorPortRange.AllocatePacketConn(network, requested)
	if err != nil {
		return nil, nil, err
	}
	port := addr.(*net.UDPAddr).Port
	r.ports.Store(port, true)
	return &trialSocket{PacketConn: socket, relay: r, port: port}, addr, nil
}

func (s *trialSocket) allowed(addr net.Addr) bool {
	peer, ok := addr.(*net.UDPAddr)
	if !ok || !peer.IP.Equal(s.relay.RelayAddress) {
		return false
	}
	_, found := s.relay.ports.Load(peer.Port)
	return found
}

func (s *trialSocket) WriteTo(data []byte, addr net.Addr) (int, error) {
	if !s.allowed(addr) {
		return 0, errors.New("trial relay requires another local allocation")
	}
	return s.PacketConn.WriteTo(data, addr)
}

func (s *trialSocket) ReadFrom(data []byte) (int, net.Addr, error) {
	for {
		count, addr, err := s.PacketConn.ReadFrom(data)
		if err != nil || s.allowed(addr) {
			return count, addr, err
		}
	}
}

func (s *trialSocket) Close() error {
	s.relay.ports.Delete(s.port)
	return s.PacketConn.Close()
}

func main() {
	secret := os.Getenv("RAINFALL_REMOTE_TURN_SECRET")
	ip := net.ParseIP(os.Getenv("RAINFALL_REMOTE_TRIAL_RELAY_IP")).To4()
	if len(secret) < 32 || ip == nil || !ip.IsPrivate() {
		log.Fatal("trial relay requires a secret and a private local IPv4 address")
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:8348")
	if err != nil {
		log.Fatal(err)
	}
	defer listener.Close()
	server, err := newRelayServer(listener, secret, ip)
	if err != nil {
		log.Fatal(err)
	}
	defer server.Close()
	log.Print("Rainfall trial TURN listening on 127.0.0.1:8348")
	stopped := make(chan os.Signal, 1)
	signal.Notify(stopped, os.Interrupt)
	<-stopped
}

func newRelayServer(listener net.Listener, secret string, ip net.IP) (*turn.Server, error) {
	logger := logging.NewDefaultLoggerFactory()
	return turn.NewServer(turn.ServerConfig{
		Realm: "rainfall-remote-trial", LoggerFactory: logger,
		AuthHandler: turn.LongTermTURNRESTAuthHandler(secret, logger.NewLogger("turn")),
		ListenerConfigs: []turn.ListenerConfig{{
			Listener: listener,
			RelayAddressGenerator: &trialRelay{RelayAddressGeneratorPortRange: turn.RelayAddressGeneratorPortRange{
				RelayAddress: ip, Address: ip.String(), MinPort: 55000, MaxPort: 55127,
			}},
			PermissionHandler: func(_ net.Addr, peer net.IP) bool { return ip.Equal(peer) },
		}},
	})
}
