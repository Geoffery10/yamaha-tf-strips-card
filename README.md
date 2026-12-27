# Yamaha TF Strips Card

A Home Assistant Lovelace card that draws a mixing console instead of a list.

Each channel gets the layout of a real strip: channel number, an **ON** button, a
scribble strip with the channel name, a vertical fader with a draggable cap, and a dB
readout with the scale printed alongside it — `+10` down to `-inf`, with unity `0`
highlighted.

## Requires

The `yamaha_tf` integration, which creates a switch and a number entity per channel.

## Usage

```yaml
type: custom:yamaha-tf-strips
title: Inputs
```

Leave `entities` out and the card finds every `number.ch_*_level` and `number.st_*_level`
entity it can see, in channel order. The matching switch is derived from the fader's
entity id, so no pairing config is needed.

To pin an explicit set:

```yaml
type: custom:yamaha-tf-strips
title: Inputs 1-8
entities:
  - number.ch_1_lapel_level
  - number.ch_2_level
```

## Interaction

- Drag the cap, or tap anywhere on the lane to jump there.
- Keyboard: arrows move 0.5 dB, Shift and Page Up/Down move 5 dB, Home and End jump to
  the ends.
- The ON button toggles the matching switch entity.
- The fader follows a taper with more travel around unity, like a real desk, and the
  readout shows `-inf` at the bottom of the lane.

The card is display-only in the sense that it holds no state of its own: everything it
shows comes from Home Assistant, and every write goes through a service call.

## Safety

This moves real audio if it is pointed at a live console. Try one channel with someone
listening before letting it near a service.

## Live meters

With the matching integration, each strip shows relative signal, not fader gain.
Inputs read before HPF (stereo before EQ), even when muted or targeting AUX.
Master, FX and AUX read post-ON. The master strip shows all 20 AUX outputs for
users with full entity read access. Hover a bar for its raw value. The printed
dB scale is for the fader only. Bars disappear when the stream goes stale.

Set `meters: false` to disable or `aux_meters: false` to hide AUX.

Bars grow green to yellow to red, with a 900 ms red peak hold. These are
relative warnings, **not a verified TF clip flag**. The default yellow and red
thresholds `[106, 123]` approximate -20 and -3 dBFS using Yamaha's PC-series
RCP table. TF1 pre/post differences support 1 count per dB, but the absolute
reference still needs comparison with a physical desk. Set `meter_thresholds`
to two increasing raw integers (1–127) to adjust the bars on this card.
