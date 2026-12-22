package io.github.manojgowdain.ssdiskdb;

/**
 * A call failed. The subclasses tell why; this class itself means that the
 * answer could not be read. A missing key is not an error.
 */
public class SSDiskDBException extends RuntimeException {
    private static final long serialVersionUID = 1;

    SSDiskDBException(String message, Throwable cause) {
        super(message, cause);
    }

    /** The server refused the API key or server ID. */
    public static final class Authentication extends SSDiskDBException {
        private static final long serialVersionUID = 1;

        Authentication(String message) {
            super(message, null);
        }
    }

    /** The server refused or failed the operation. */
    public static final class Operation extends SSDiskDBException {
        private static final long serialVersionUID = 1;

        /** The operation. */
        private final String action;
        /** The status. */
        private final int status;

        Operation(String action, int status, String message) {
            super(message, null);
            this.action = action;
            this.status = status;
        }

        /**
         * The server's name of the operation.
         *
         * @return the name, such as {@code rename}
         */
        public String action() {
            return action;
        }

        /**
         * What kind of failure this is.
         *
         * @return 400 for a mistake in the request, 413 for a request over the
         *     server's limits, 500 for everything else
         */
        public int status() {
            return status;
        }
    }

    /** The server could not be reached, or the connection failed or timed out during a call. */
    public static final class Connection extends SSDiskDBException {
        private static final long serialVersionUID = 1;

        /** Whether time ran out. */
        private final boolean timeout;
        /** Whether a write is in doubt. */
        private final boolean outcomeUnknown;

        Connection(String message, boolean timeout, boolean outcomeUnknown, Throwable cause) {
            super(message, cause);
            this.timeout = timeout;
            this.outcomeUnknown = outcomeUnknown;
        }

        /**
         * Whether the time limit of the call or of connecting ran out.
         *
         * @return true after a timeout
         */
        public boolean isTimeout() {
            return timeout;
        }

        /**
         * Whether a write was (or may have been) sent without an answer: the server may or may not
         * have applied it. The client never repeats such a write; decide in your code whether that
         * is safe.
         *
         * @return true if the write is in doubt
         */
        public boolean isOutcomeUnknown() {
            return outcomeUnknown;
        }
    }
}
