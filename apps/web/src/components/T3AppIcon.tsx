// The production Silan app icon, whatever this build's channel.
import appIconUrl from "../../../../assets/silan/platform/prod/web-apple-touch-180.png";

export function T3AppIcon(props: { readonly className?: string }) {
  return <img src={appIconUrl} alt="" className={props.className} />;
}
