import React from "react";
import InternetRemoteAssist from "../components/InternetRemoteAssist";
import { PageHead } from "../context";
import "../remote-assist.css";

export default function RemoteAssist() {
  return <>
    <PageHead title="远控" />
    <InternetRemoteAssist />
  </>;
}
