package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"strconv"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"

	"github.com/manojgowdain/ssdiskdb-go/internal/pb"
)

// grpcClient has its own HTTP/2 connection.
type grpcClient struct {
	connection *grpc.ClientConn
	service    pb.SSDiskDBClient
	ctx        context.Context
}

func newGRPC(s settings) (client, error) {
	connection, err := grpc.NewClient(s.address,
		grpc.WithTransportCredentials(insecure.NewCredentials()), grpc.WithDisableRetry())
	if err != nil {
		return nil, err
	}
	c := &grpcClient{connection, pb.NewSSDiskDBClient(connection), metadata.AppendToOutgoingContext(
		context.Background(), "authorization", "Bearer "+s.key, "x-ssdiskdb-server-id", s.id)}
	_, err = c.service.Handshake(c.ctx, &pb.HandshakeRequest{ServerId: s.id})
	return c, err
}

func encode(value string) *pb.Value {
	payload, _ := json.Marshal(value)
	return &pb.Value{Payload: payload}
}

func decode(r *pb.GetResponse) (value string, err error) {
	err = json.Unmarshal(r.GetValue().GetPayload(), &value)
	return value, err
}

func (c *grpcClient) get(key string) (string, bool, error) {
	r, err := c.service.Get(c.ctx, &pb.GetRequest{Key: key})
	if err != nil || !r.GetFound() {
		return "", false, err
	}
	value, err := decode(r)
	return value, true, err
}

func affected(r *pb.MutationResponse, err error, want int) error {
	if err == nil && int(r.GetAffected()) != want {
		err = fmt.Errorf("%d affected, not %d", r.GetAffected(), want)
	}
	return err
}

func (c *grpcClient) set(key, value string) error {
	r, err := c.service.Set(c.ctx, &pb.SetRequest{Key: key, Value: encode(value)})
	return affected(r, err, 1)
}

func (c *grpcClient) mget(keys []string) ([]string, error) {
	r, err := c.service.MGet(c.ctx, &pb.MGetRequest{Keys: keys})
	if err != nil {
		return nil, err
	}
	values := make([]string, len(r.GetValues()))
	for i, item := range r.GetValues() {
		if values[i], err = decode(item); err != nil {
			return nil, err
		}
	}
	return values, nil
}

func (c *grpcClient) mset(keys, values []string) error {
	request := &pb.MSetRequest{}
	for i, key := range keys {
		request.Entries = append(request.Entries, &pb.MSetEntry{Key: key, Value: encode(values[i])})
	}
	r, err := c.service.MSet(c.ctx, request)
	return affected(r, err, len(keys))
}

func (c *grpcClient) close() { c.connection.Close() }

// respClient speaks the Redis protocol on one TCP connection.
type respClient struct {
	connection net.Conn
	in         *bufio.Reader
	out        *bufio.Writer
}

func newRESP(s settings) (client, error) {
	connection, err := net.DialTimeout("tcp", s.address, 5*time.Second)
	if err != nil {
		return nil, err
	}
	c := &respClient{connection, bufio.NewReader(connection), bufio.NewWriter(connection)}
	return c, c.ok("AUTH", s.id, s.key)
}

// do sends one command. A bulk string is a *string, nil when it is null.
func (c *respClient) do(args ...string) (any, error) {
	fmt.Fprintf(c.out, "*%d\r\n", len(args))
	for _, arg := range args {
		c.out.WriteString("$" + strconv.Itoa(len(arg)) + "\r\n" + arg + "\r\n")
	}
	if err := c.out.Flush(); err != nil {
		return nil, err
	}
	return c.reply()
}

func (c *respClient) reply() (any, error) {
	line, err := c.in.ReadString('\n')
	if err != nil {
		return nil, err
	}
	if len(line) < 3 {
		return nil, errors.New("short reply")
	}
	text := line[1 : len(line)-2]
	switch line[0] {
	case '+':
		return text, nil
	case '-':
		return nil, errors.New(text)
	case ':':
		return strconv.Atoi(text)
	case '$', '*':
		n, err := strconv.Atoi(text)
		if err != nil {
			return nil, err
		}
		if line[0] == '*' {
			items := make([]any, max(n, 0))
			for i := range items {
				if items[i], err = c.reply(); err != nil {
					return nil, err
				}
			}
			return items, nil
		}
		if n < 0 {
			return (*string)(nil), nil
		}
		data := make([]byte, n+2)
		if _, err := io.ReadFull(c.in, data); err != nil {
			return nil, err
		}
		value := string(data[:n])
		return &value, nil
	}
	return nil, fmt.Errorf("unexpected reply %q", line)
}

func (c *respClient) ok(args ...string) error {
	reply, err := c.do(args...)
	if err == nil && reply != "OK" {
		err = fmt.Errorf("%s answered %v, not OK", args[0], reply)
	}
	return err
}

func (c *respClient) get(key string) (string, bool, error) {
	reply, err := c.do("GET", key)
	if err != nil {
		return "", false, err
	}
	value, ok := reply.(*string)
	if !ok {
		return "", false, fmt.Errorf("GET answered %v", reply)
	}
	if value == nil {
		return "", false, nil
	}
	return *value, true, nil
}

func (c *respClient) set(key, value string) error { return c.ok("SET", key, value) }

func (c *respClient) mget(keys []string) ([]string, error) {
	reply, err := c.do(append([]string{"MGET"}, keys...)...)
	if err != nil {
		return nil, err
	}
	items, _ := reply.([]any)
	values := make([]string, len(items))
	for i, item := range items {
		if value, ok := item.(*string); ok && value != nil {
			values[i] = *value
		}
	}
	return values, nil
}

func (c *respClient) mset(keys, values []string) error {
	args := []string{"MSET"}
	for i, key := range keys {
		args = append(args, key, values[i])
	}
	return c.ok(args...)
}

func (c *respClient) close() { c.connection.Close() }
