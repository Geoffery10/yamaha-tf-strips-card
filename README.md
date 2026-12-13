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
