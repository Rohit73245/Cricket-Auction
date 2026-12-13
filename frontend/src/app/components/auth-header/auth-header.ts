import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ThemeToggle } from '../theme-toggle/theme-toggle';

@Component({
  selector: 'app-auth-header',
  imports: [RouterLink, ThemeToggle],
  templateUrl: './auth-header.html',
  styleUrl: './auth-header.css',
})
export class AuthHeader {}
