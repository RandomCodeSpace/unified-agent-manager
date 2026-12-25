package browser

import "syscall"

// endWithUs makes Linux end the program also when UAM is killed.
func endWithUs(attr *syscall.SysProcAttr) { attr.Pdeathsig = syscall.SIGKILL }
