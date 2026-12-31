import {useEffect} from "react";
import {pushContractSmsSnapshot} from "./fanqie-contract-sms";

// Contract automation polls the main-process inbox. Mirror the renderer snapshot on
// the same cadence, but use the account-independent remote-SMS bridge so switching
// away from the Fanqie panel cannot leave the signing machine without codes.
export function useContractSmsPush(active: boolean, _accountId?: string) {
  useEffect(() => {
    if (!active) return;
    pushContractSmsSnapshot();
    const timer = setInterval(pushContractSmsSnapshot, 1_500);
    return () => clearInterval(timer);
  }, [active]);
}
