package engine

import (
	"context"
	"strings"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/propagation"
	"go.opentelemetry.io/otel/trace"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/stats"
	"google.golang.org/grpc/status"
)

// traceStats follows the complete RPC lifetime, including streaming calls.
// Only RPC names and status codes are exported; error messages can contain data.
type traceStats struct{}

func (traceStats) TagRPC(ctx context.Context, info *stats.RPCTagInfo) context.Context {
	name := strings.TrimPrefix(info.FullMethodName, "/")
	ctx, _ = otel.Tracer("ssdiskdb-dashboard").Start(ctx, name, trace.WithSpanKind(trace.SpanKindClient), trace.WithAttributes(attribute.String("rpc.system", "grpc")))
	carrier := propagation.MapCarrier{}
	otel.GetTextMapPropagator().Inject(ctx, carrier)
	md, _ := metadata.FromOutgoingContext(ctx)
	if md == nil {
		md = metadata.MD{}
	}
	for key, value := range carrier {
		md.Set(key, value)
	}
	return metadata.NewOutgoingContext(ctx, md)
}

func (traceStats) HandleRPC(ctx context.Context, event stats.RPCStats) {
	if end, ok := event.(*stats.End); ok {
		span := trace.SpanFromContext(ctx)
		span.SetAttributes(attribute.Int("rpc.grpc.status_code", int(status.Code(end.Error))))
		if end.Error != nil {
			span.SetStatus(codes.Error, "")
		}
		span.End()
	}
}

func (traceStats) TagConn(ctx context.Context, _ *stats.ConnTagInfo) context.Context { return ctx }
func (traceStats) HandleConn(context.Context, stats.ConnStats)                       {}
