import PublicationHistory from "../components/PublicationHistory";
import React from "react";
import { useStudio, PageHead } from "../context";
export default function Insights() {
  const { data } = useStudio();
  return (
    <>
      <PageHead title="数据看板" />
      <PublicationHistory key={data.mode} />
    </>
  );
}
