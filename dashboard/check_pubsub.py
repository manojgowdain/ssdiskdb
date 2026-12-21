"""Exercise live dashboard Pub/Sub against the disposable engine and RESP listener."""
from contextlib import ExitStack
import http.client
import json
import socket
import time
from urllib.parse import quote, urlsplit


def check(url, cookie, resp_port):
    def request(method, path, body=None, want=200, auth=cookie):
        with ExitStack() as stack:
            conn = http.client.HTTPConnection(urlsplit(url).netloc, timeout=10)
            stack.callback(conn.close)
            headers = {"Cookie": auth}
            if body is not None:
                headers["Content-Type"] = "application/json"
                body = json.dumps(body).encode()
            conn.request(method, path, body, headers)
            response = conn.getresponse()
            data = response.read()
            assert response.status == want, (path, response.status, data[:500])
            return json.loads(data)

    def publish(channel, message):
        return request("POST", "/api/pubsub/publish", {"channel": channel, "message": message})["receivers"]

    def channels():
        return request("GET", "/api/pubsub/channels")

    def subscribe(stack, channel):
        conn = stack.enter_context(socket.create_connection(("127.0.0.1", resp_port), timeout=10))
        reader = stack.enter_context(conn.makefile("rb"))
        name = channel.encode()
        conn.sendall(b"*2\r\n$9\r\nSUBSCRIBE\r\n$" + str(len(name)).encode() + b"\r\n" + name + b"\r\n")

        def read():
            line = reader.readline()
            if line.startswith(b"*"):
                return [read() for _ in range(int(line[1:]))]
            if line.startswith(b"$"):
                size = int(line[1:])
                data = reader.read(size)
                assert reader.read(2) == b"\r\n"
                return data
            if line.startswith(b":"):
                return int(line[1:])
            raise AssertionError(line)

        assert read() == [b"subscribe", name, 1]

    def open_events(stack, pattern):
        conn = http.client.HTTPConnection(urlsplit(url).netloc, timeout=10)
        stack.callback(conn.close)
        conn.request("GET", "/api/pubsub/events?pattern=" + quote(pattern), headers={"Cookie": cookie})
        response = stack.enter_context(conn.getresponse())
        assert response.status == 200, response.status
        assert response.getheader("Content-Type").startswith("text/event-stream")
        assert response.readline() == b"retry: 3000\n"
        assert response.readline() == b"\n"
        return response

    request("GET", "/api/pubsub/channels", want=401, auth="")
    request("GET", "/api/pubsub/events?pattern=" + "x" * 257, want=400)
    for invalid in ({"channel": "", "message": "v"}, {"channel": "x", "message": 1},
                    {"channel": "x" * 257, "message": "v"}, {"channel": "x", "message": "x" * 65536}):
        request("POST", "/api/pubsub/publish", invalid, want=400)
    assert channels() == []
    with ExitStack() as subscribers:
        subscribe(subscribers, "orders.new")
        subscribe(subscribers, "orders.new")
        subscribe(subscribers, "other")
        assert channels() == [{"channel": "orders.new", "subscribers": 2},
                              {"channel": "other", "subscribers": 1}]
        with ExitStack() as events:
            stream = open_events(events, "orders.*")
            assert publish("other", "not watched") == 1
            assert publish("orders.new", "hello\nworld") == 3
            line = stream.readline()
            assert line.startswith(b"data: "), line
            value = json.loads(line[6:])
            assert value["channel"] == "orders.new" and value["message"] == "hello\nworld", value
            assert isinstance(value["at"], int) and value["at"] > 0
            assert stream.readline() == b"\n"
            assert channels()[0]["subscribers"] == 2
        # Closing the browser connection must release the engine subscription.
        deadline = time.monotonic() + 5
        while publish("orders.new", "closed") != 2:
            assert time.monotonic() < deadline, "Disconnected listener was not released"
            time.sleep(0.05)
    # The engine asynchronously drops exact RESP subscriptions on disconnect.
    deadline = time.monotonic() + 5
    while channels():
        assert time.monotonic() < deadline, "RESP subscriptions leaked"
        time.sleep(0.05)
    print("Pub/Sub SSE pattern, receiver counts, validation and disconnect verified.", flush=True)
