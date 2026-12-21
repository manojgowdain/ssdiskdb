package server

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"sort"
	"time"
	"unicode/utf16"

	"github.com/manojgowdain/ssdiskdb/dashboard/internal/engine/pb"
	"golang.org/x/text/collate"
	"golang.org/x/text/language"
)

const (
	maxEventStreams = 32
	pubsubBodyLimit = 64 << 10
	eventHeartbeat  = 15 * time.Second
	eventWriteLimit = 10 * time.Second
)

type channelCount struct {
	Channel     string `json:"channel"`
	Subscribers uint64 `json:"subscribers"`
}

func (a *authAPI) pubsub(w http.ResponseWriter, r *http.Request, id identity) {
	switch r.URL.Path {
	case "/api/pubsub/events":
		a.pubsubEvents(w, r, id)
	case "/api/pubsub/channels":
		list, err := a.engine.PubSubChannels(r.Context(), &pb.PatternRequest{Pattern: "*"})
		if err != nil {
			problem(w, http.StatusBadGateway, "Engine Pub/Sub channels unavailable")
			return
		}
		counts := make([]channelCount, 0, len(list.Counts))
		for _, item := range list.Counts {
			counts = append(counts, channelCount{item.Channel, item.Subscribers})
		}
		order := collate.New(language.English)
		sort.SliceStable(counts, func(i, j int) bool {
			if counts[i].Subscribers != counts[j].Subscribers {
				return counts[i].Subscribers > counts[j].Subscribers
			}
			return order.CompareString(counts[i].Channel, counts[j].Channel) < 0
		})
		reply(w, http.StatusOK, counts)
	case "/api/pubsub/publish":
		a.pubsubPublish(w, r)
	}
}

func (a *authAPI) pubsubPublish(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Channel *string `json:"channel"`
		Message *string `json:"message"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, pubsubBodyLimit))
	if err := decoder.Decode(&input); err != nil || decoder.Decode(new(any)) != io.EOF {
		problem(w, http.StatusBadRequest, "The body must be JSON and at most 64 KiB")
		return
	}
	if input.Channel == nil || *input.Channel == "" || len(utf16.Encode([]rune(*input.Channel))) > 256 {
		problem(w, http.StatusBadRequest, "channel must be a string of 1 to 256 characters")
		return
	}
	if input.Message == nil {
		problem(w, http.StatusBadRequest, "message must be a string")
		return
	}
	result, err := a.engine.Publish(r.Context(), &pb.PublishRequest{Channel: *input.Channel, Message: *input.Message})
	if err != nil {
		problem(w, http.StatusBadGateway, "Engine publish failed")
		return
	}
	reply(w, http.StatusOK, map[string]uint64{"receivers": result.Count})
}

func (a *authAPI) pubsubEvents(w http.ResponseWriter, r *http.Request, id identity) {
	pattern := r.URL.Query().Get("pattern")
	if pattern == "" {
		pattern = "*"
	}
	if len(utf16.Encode([]rune(pattern))) > 256 {
		problem(w, http.StatusBadRequest, "pattern must be at most 256 characters")
		return
	}
	if a.eventStreams.Add(1) > maxEventStreams {
		a.eventStreams.Add(-1)
		w.Header().Set("Retry-After", "10")
		problem(w, http.StatusTooManyRequests, "At most 32 event streams can be open at once")
		return
	}
	defer a.eventStreams.Add(-1)
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	if a.shutdown != nil {
		stop := context.AfterFunc(a.shutdown, cancel)
		defer stop()
	}

	// The engine installs the subscription before sending response headers.
	// Only expose a live SSE connection after those headers arrive.
	timer := time.AfterFunc(15*time.Second, cancel)
	defer timer.Stop()
	stream, err := a.engine.SubscribeEvents(ctx, &pb.SubscribeRequest{Patterns: []string{pattern}})
	if err == nil {
		_, err = stream.Header()
	}
	timer.Stop()
	if err != nil {
		problem(w, http.StatusBadGateway, "Engine Pub/Sub stream unavailable")
		return
	}

	control := http.NewResponseController(w)
	write := func(data []byte) bool {
		// A slow/disconnected browser cannot keep a stream slot indefinitely.
		_ = control.SetWriteDeadline(time.Now().Add(eventWriteLimit))
		_, err := w.Write(data)
		if err == nil {
			err = control.Flush()
		}
		_ = control.SetWriteDeadline(time.Time{})
		return err == nil
	}
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache, no-transform")
	w.Header().Set("X-Accel-Buffering", "no")
	if !write([]byte("retry: 3000\n\n")) {
		return
	}

	// One buffered message is enough to select between deliveries, disconnect
	// and heartbeats without accumulating a second queue in the dashboard.
	events := make(chan *pb.PubSubEvent, 1)
	go func() {
		defer close(events)
		for {
			event, err := stream.Recv()
			if err != nil {
				return
			}
			select {
			case events <- event:
			case <-ctx.Done():
				return
			}
		}
	}()
	heartbeat := time.NewTicker(eventHeartbeat)
	defer heartbeat.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-heartbeat.C:
			// Sessions can expire or be revoked while a browser is listening.
			current, err := a.identity(r)
			if err != nil || current.role != id.role || current.name != id.name || !write([]byte(": keep-alive\n\n")) {
				return
			}
		case event, ok := <-events:
			if !ok {
				return
			}
			message := struct {
				Channel string `json:"channel"`
				Message string `json:"message"`
				At      int64  `json:"at"`
			}{event.Channel, event.Message, event.AtMs}
			raw, err := json.Marshal(message)
			if err != nil || !write(append(append([]byte("data: "), raw...), '\n', '\n')) {
				return
			}
		}
	}
}
