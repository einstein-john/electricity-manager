"use client";

// Where an invitation link lands. The code is in the part after #, which browsers never send to a
// server. It's kept in this browser and the app opens: it shows the invitation once the person is
// signed in, also when they come back through the emailed link.
import { useEffect } from "react";
import { invitation } from "../Apartment.js";
import { Opening } from "../motion.js";

export default function JoinLink() {
  useEffect(() => {
    const code = location.hash.slice(1);
    if (code) invitation.set(code.slice(0, 40));
    location.replace("/");
  }, []);
  return <main className="app"><Opening /></main>;
}
