package copilot

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"syscall"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// errStalled ends a download that got nothing for cliStallTimeout.
var errStalled = errors.New("the download stalled")

// httpStatus is an answer other than 200 OK to a download.
type httpStatus int

func (s httpStatus) Error() string { return fmt.Sprintf("HTTP %d", int(s)) }

// npmCodeRE finds the code that npm starts its error output with ("npm ERR!"
// before npm 10).
var npmCodeRE = regexp.MustCompile(`npm (?:error|ERR!) code (\S+)`)

// npmCauses classes npm's error codes. A code that is not here and starts
// with "E5" is the HTTP status of a source with a fault.
var npmCauses = map[string]string{
	"E403": agentapi.CLIRefused, "E404": agentapi.CLIRefused, "E451": agentapi.CLIRefused, "ETARGET": agentapi.CLIRefused, "ENOVERSIONS": agentapi.CLIRefused,
	"ECONNRESET": agentapi.CLINetwork, "ECONNREFUSED": agentapi.CLINetwork, "ENOTFOUND": agentapi.CLINetwork, "EAI_AGAIN": agentapi.CLINetwork,
	"EHOSTUNREACH": agentapi.CLINetwork, "ENETUNREACH": agentapi.CLINetwork, "EPIPE": agentapi.CLINetwork, "EPROTO": agentapi.CLINetwork,
	"ERR_SOCKET_CLOSED": agentapi.CLINetwork, "E407": agentapi.CLINetwork, "E429": agentapi.CLINetwork,
	"SELF_SIGNED_CERT_IN_CHAIN": agentapi.CLINetwork, "UNABLE_TO_GET_ISSUER_CERT_LOCALLY": agentapi.CLINetwork, "UNABLE_TO_VERIFY_LEAF_SIGNATURE": agentapi.CLINetwork,
	"ETIMEDOUT": agentapi.CLITime, "ESOCKETTIMEDOUT": agentapi.CLITime, "ERR_SOCKET_TIMEOUT": agentapi.CLITime,
	"ECONNECTIONTIMEOUT": agentapi.CLITime, "EIDLETIMEOUT": agentapi.CLITime, "ERESPONSETIMEOUT": agentapi.CLITime, "ETRANSFERTIMEOUT": agentapi.CLITime,
	"EACCES": agentapi.CLIRoomOrRights, "EPERM": agentapi.CLIRoomOrRights, "EROFS": agentapi.CLIRoomOrRights, "ENOSPC": agentapi.CLIRoomOrRights, "EDQUOT": agentapi.CLIRoomOrRights,
}

// downloadTexts tell the owner why a release could not be downloaded.
var downloadTexts = map[string]string{
	agentapi.CLIRefused: "The package source does not give out this version yet. The installed version stays in use.",
	agentapi.CLINetwork: "The connection to the package source failed. The installed version stays in use.",
	agentapi.CLITime:    "The package source did not answer in time. The installed version stays in use.",
}

// updateFailure is err, which ended an update, with its cause. While the
// release was only downloaded, downloading, it has a text for the owner too.
func updateFailure(err error, downloading bool) error {
	if err == nil {
		return nil
	}
	f := &agentapi.CLIUpdateError{Cause: updateCause(err), Err: err}
	if downloading {
		f.Text = downloadTexts[f.Cause]
	}
	return f
}

func updateCause(err error) string {
	var (
		status  httpStatus
		network net.Error
		request *url.Error
	)
	if code := npmCodeRE.FindStringSubmatch(err.Error()); code != nil {
		switch cause := npmCauses[code[1]]; {
		case cause != "":
			return cause
		case code[1] == "FETCH_ERROR" && strings.Contains(err.Error(), "network timeout"):
			return agentapi.CLITime
		case code[1] == "FETCH_ERROR", strings.HasPrefix(code[1], "E5"):
			return agentapi.CLINetwork
		}
		return agentapi.CLIOther
	}
	switch {
	case errors.Is(err, agentapi.ErrCLIIncompatible):
		return agentapi.CLIIncompatible
	case errors.Is(err, fs.ErrPermission), errors.Is(err, syscall.ENOSPC), errors.Is(err, syscall.EDQUOT), errors.Is(err, syscall.EROFS):
		return agentapi.CLIRoomOrRights
	case errors.Is(err, context.Canceled):
		return agentapi.CLIOther // the service stops
	case errors.As(err, &status):
		switch {
		case status == http.StatusForbidden, status == http.StatusNotFound, status == http.StatusGone, status == http.StatusUnavailableForLegalReasons:
			return agentapi.CLIRefused
		case status >= 500, status == http.StatusProxyAuthRequired, status == http.StatusTooManyRequests:
			return agentapi.CLINetwork
		}
	case errors.Is(err, errStalled), errors.Is(err, context.DeadlineExceeded), errors.As(err, &network) && network.Timeout():
		return agentapi.CLITime
	case errors.Is(err, io.ErrUnexpectedEOF), errors.As(err, &request), errors.As(err, &network):
		return agentapi.CLINetwork
	}
	return agentapi.CLIOther
}

// movingBody is a download that ends with errStalled once nothing of it came
// for cliStallTimeout. One that moves, however slowly, goes on.
type movingBody struct {
	io.ReadCloser
	timer *time.Timer
	ctx   context.Context
	end   context.CancelCauseFunc
}

func (b *movingBody) Read(p []byte) (int, error) {
	n, err := b.ReadCloser.Read(p)
	if n > 0 {
		b.timer.Reset(cliStallTimeout)
	}
	if err != nil && errors.Is(context.Cause(b.ctx), errStalled) {
		err = errStalled
	}
	return n, err
}

func (b *movingBody) Close() error {
	b.timer.Stop()
	defer b.end(nil)
	return b.ReadCloser.Close()
}
