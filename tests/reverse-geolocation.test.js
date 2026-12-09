import assert from "node:assert/strict";
import { describe, it, beforeEach } from "node:test";
import {
  clearReverseGeolocationCache,
  formatReverseGeocodedLocation,
  normalizeLocationLabel,
  resolveCoordinateLocation,
} from "../src/shared/utils/reverse-geolocation.js";
import { formatApproxLocation, LOCATION_UNAVAILABLE } from "../src/shared/utils/ip-geolocation.js";

describe("session reverse geolocation", () => {
  beforeEach(() => clearReverseGeolocationCache());

  it("formats trusted server geocoder fields into a concise place label", () => {
    assert.equal(
      formatReverseGeocodedLocation({
        city: "Chandigarh",
        state: "Chandigarh",
        country: "India",
      }),
      "Chandigarh, India",
    );
    assert.equal(
      formatReverseGeocodedLocation({ town: "Small Town", county: "County", country: "India" }),
      "Small Town, County, India",
    );
    assert.equal(
      formatReverseGeocodedLocation({ village: "Vapi", state: "Gujarat", country: "India" }),
      "Vapi, Gujarat, India",
    );
    assert.equal(
      formatReverseGeocodedLocation({ municipality: "Municipality", country: "India" }),
      "Municipality, India",
    );
    assert.equal(
      formatReverseGeocodedLocation({ state: "Gujarat", country: "India" }),
      "Gujarat, India",
    );
    assert.equal(formatReverseGeocodedLocation({ city: "<script>" }), "");
    assert.equal(
      formatReverseGeocodedLocation({ city: "Place name by OpenStreetMap contributors" }),
      "",
    );
    assert.equal(normalizeLocationLabel("© OpenStreetMap contributors"), "");
    assert.equal(normalizeLocationLabel("Vapi, Gujarat, India"), "Vapi, Gujarat, India");
  });

  it("reverse-geocodes server-side and caches nearby coordinates", async () => {
    const requests = [];
    const fetchImpl = async (url, options) => {
      requests.push({ url: new URL(url), options });
      return {
        ok: true,
        json: async () => ({
          address: { city: "Chandigarh", state: "Chandigarh", country: "India" },
        }),
      };
    };

    const one = await resolveCoordinateLocation(30.7333, 76.7794, {
      fetchImpl,
      url: "https://geocoder.test/reverse",
    });
    const two = await resolveCoordinateLocation(30.73331, 76.77941, {
      fetchImpl,
      url: "https://geocoder.test/reverse",
    });

    assert.equal(one, "Chandigarh, India");
    assert.equal(two, "Chandigarh, India");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url.searchParams.get("lat"), "30.7333");
    assert.equal(requests[0].url.searchParams.get("lon"), "76.7794");
    assert.match(requests[0].options.headers["User-Agent"], /Chatty/);
  });

  it("returns an empty result if the provider is unavailable", async () => {
    const result = await resolveCoordinateLocation(30, 76, {
      fetchImpl: async () => ({ ok: false }),
      url: "https://geocoder.test/reverse",
    });
    assert.equal(result, "");
  });

  it("returns an empty result for an empty address response", async () => {
    const result = await resolveCoordinateLocation(20.37, 72.9, {
      fetchImpl: async () => ({ ok: true, json: async () => ({ address: {} }) }),
      url: "https://geocoder.test/reverse",
    });
    assert.equal(result, "");
  });

  it("rejects attribution or provider metadata even when returned as address fields", async () => {
    const result = await resolveCoordinateLocation(20.38, 72.91, {
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          address: {
            city: "Place name by OpenStreetMap contributors",
            country: "India",
          },
        }),
      }),
      url: "https://geocoder.test/reverse",
    });
    assert.equal(result, "India");
  });

  it("keeps IP fallback labels geographical and reports unavailable when provider text appears", () => {
    assert.equal(
      formatApproxLocation({ city: "Surat", region: "Gujarat", country: "India" }),
      "Surat, Gujarat, India",
    );
    assert.equal(
      formatApproxLocation({ city: "Place name by OpenStreetMap contributors" }),
      LOCATION_UNAVAILABLE,
    );
  });
});
