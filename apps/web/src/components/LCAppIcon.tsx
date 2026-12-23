// The production icon, as GitHub shows the LineCamp app, whatever this build's channel.
import appIconUrl from "../../../../assets/prod/lc-black-web-apple-touch-180.png";

export function LCAppIcon(props: { readonly className?: string }) {
  return <img src={appIconUrl} alt="" className={props.className} />;
}
