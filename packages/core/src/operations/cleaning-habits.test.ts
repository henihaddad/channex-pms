import { describe, expect, it } from "vitest";
import {
  cleaningHabits,
  cleanMinutes,
  cleanWindow,
  parseCleaningHabits,
} from "./cleaning-habits.js";

describe("how a place is cleaned (OPS-13)", () => {
  it("is what was said for the place, then for all places, then the usual", () => {
    expect(cleaningHabits(undefined)).toEqual({ minutes: 120, every: 0 });
    expect(cleaningHabits({ every: 7 }, { minutes: 240 })).toEqual({ minutes: 240, every: 7 });
    expect(cleaningHabits({ every: 7 }, { every: 0 })).toEqual({ minutes: 120, every: 0 });
  });
  it("leaves out what makes no sense", () => {
    expect(parseCleaningHabits({ minutes: 5, every: 2.5 })).toEqual({});
    expect(parseCleaningHabits({ minutes: "90", every: -1 })).toEqual({});
    expect(parseCleaningHabits("x")).toEqual({});
  });
  it("counts every kind of clean by the size of the place", () => {
    const of = (whole: number) =>
      ["changeover", "departure", "extra", "mid_stay", "deep", "inspection", "linen"].map((k) =>
        cleanMinutes(k, whole),
      );
    expect(of(120)).toEqual([120, 120, 120, 60, 240, 30, 20]);
    expect(of(45)).toEqual([45, 45, 45, 25, 90, 30, 20]);
  });
});

describe("the hours of a clean added by hand (OPS-12)", () => {
  const stay = (
    arrivalDate: string,
    departureDate: string,
    checkIn = "15:00",
    checkOut = "11:00",
  ) => ({
    arrivalDate,
    departureDate,
    checkIn,
    checkOut,
  });
  const day = "2026-12-30";
  it("fits between who leaves and who comes", () => {
    expect(cleanWindow([], day)).toEqual({ from: "11:00", to: "16:00" });
    // somebody is there all day
    expect(cleanWindow([stay("2026-12-28", "2027-01-02")], day)).toEqual({
      from: "11:00",
      to: "16:00",
    });
    expect(
      cleanWindow([stay("2026-12-27", day, "15:00", "10:00"), stay(day, "2027-01-02")], day),
    ).toEqual({ from: "10:00", to: "14:30" });
    expect(cleanWindow([stay(day, "2027-01-02", "11:30")], day)).toEqual({
      from: "08:00",
      to: "11:00",
    });
  });
  it("never ends before it starts", () => {
    expect(cleanWindow([stay("2026-12-27", day, "15:00", "17:00")], day)).toEqual({
      from: "17:00",
      to: "20:00",
    });
    // leaves at four, the next one comes at three: somebody agreed something odd
    expect(
      cleanWindow([stay("2026-12-27", day, "15:00", "16:00"), stay(day, "2027-01-02")], day),
    ).toEqual({ from: "16:00", to: "20:00" });
  });
});
